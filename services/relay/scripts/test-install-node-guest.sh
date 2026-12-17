#!/bin/sh
# What scripts/test-install-node.sh runs inside each container.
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
publish() { rm -rf /test/site/*; cp -R "/test/$1/." /test/site/; }
# run <expected status> <text the output has> <arguments...>
run() {
	want=$1 text=$2
	shift 2
	out=$(sh -s -- --lang en "$@" </test/install.sh 2>&1)
	got=$?
	if [ "$got" = "$want" ] && printf '%s' "$out" | grep -q "$text"; then return 0; fi
	printf '%s\n' "--- exit $got, wanted $want and '$text':" "$out" | sed 's/^/        /'
	return 1
}
# Every file but those that a running system and the user tools change by themselves.
snapshot() {
	find / -xdev \( -path /proc -o -path /sys -o -path /run -o -path /tmp -o -path /test -o -path /var/log -o -path /var/tmp -o -path /var/lib/systemd -o -path /var/lib/dnf -o -path /var/cache \) -prune \
		-o \( -type f -o -type l -o -type d \) ! -name 'passwd-' ! -name 'shadow-' ! -name 'group-' ! -name 'gshadow-' ! -name '.pwd.lock' ! -name '.updated' ! -name '__db.*' \
		-printf '%p %y %m %U %G %s %l' \( -type f -printf ' %T@' -o -true \) -printf '\n' 2>/dev/null |
		sed -E 's/^(\/[^ ]* d [0-9]+ [0-9]+ [0-9]+) [0-9]+/\1/; s/^(\/etc\/(passwd|shadow|group|gshadow) .*) [0-9.]+$/\1/' | sort
	sha256sum /etc/passwd /etc/group /etc/shadow
}
ports() { cat /proc/net/tcp /proc/net/tcp6 | awk '$4 == "0A" { print $2 }' | sort -u; }
pin() { api node | sed 's/.*"pin":"\([^"]*\)".*/\1/'; }
port() { sed -n 's/^KETTU_RELAY_LISTEN=.*:\([0-9]*\)$/\1/p' /etc/yuyu-node.env; }
active() { systemctl is-active --quiet yuyu-node; }
version_is() { [ "$(/opt/yuyu-node/bin/yuyu-relay version)" = "$1" ]; }
answers() { [ "$(curl -sk -o /dev/null -w '%{http_code}' "https://127.0.0.1:$(port)/v1")" = 200 ]; }
# The install command run again after the node's key was lost, and the key then put back.
other_key() {
	mv /var/lib/yuyu-node /tmp/kept
	run 1 "wrong, expired or used" "$1"
	refused=$?
	systemctl stop yuyu-node
	rm -rf /var/lib/yuyu-node
	mv /tmp/kept /var/lib/yuyu-node
	systemctl reset-failed yuyu-node
	systemctl restart yuyu-node
	sleep 3
	return $refused
}
# An upgrade killed once it has put version $1 in place.
cut_short() {
	sh -s -- upgrade </test/install.sh >/dev/null 2>&1 &
	upgrading=$!
	for _ in $(seq 200); do
		if version_is "$1"; then break; fi
		sleep 0.1
	done
	kill -9 "$upgrading"
	version_is "$1" && [ -e /opt/yuyu-node/bin/yuyu-relay.old ]
}
beating() { before=$(api node | sed 's/.*"beats":\([0-9]*\).*/\1/'); systemctl restart yuyu-node; for _ in 1 2 3 4 5 6 7 8 9 10; do sleep 1; [ "$(api node | sed 's/.*"beats":\([0-9]*\).*/\1/')" -le "$before" ] || return 0; done; return 1; }

. /etc/os-release
echo "  $PRETTY_NAME, $(systemctl --version | head -n 1), $(openssl version)"
publish 0.2.0
/test/serve 127.0.0.1:8080 /test/site 2>/test/serve.log &
sleep 1
code=$(api code)
snapshot >/tmp/before
ports >/tmp/ports-before

echo " N27: refused, and nothing changed"
printf 'x' >>/test/site/latest/download/SHA256SUMS
check "wrong signature" run 1 "signature is wrong" "$code"
publish 0.2.0
for f in /test/site/download/v0.2.0/*.tar.gz; do printf 'x' >>"$f"; done
check "wrong checksum" run 1 "does not match its signed checksum" "$code"
publish 0.2.0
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
first_port=$(port) first_pin=$(pin)
check "port from 20000 to 32000" test "$first_port" -ge 20000 -a "$first_port" -le 32000
check "runs as its user" sh -c '[ "$(ps -o user= -p "$(systemctl show -p MainPID --value yuyu-node)" | cut -c1-7)" = yuyu-no ]'
check "data closed to others" sh -c '[ "$(stat -c "%a %U" /var/lib/yuyu-node)" = "700 yuyu-node" ] && [ "$(stat -c "%a %U" /etc/yuyu-node.env)" = "600 root" ]'
check "the code is gone" sh -c '! grep -rqF "$1" /var/lib/yuyu-node /etc /opt' sh "$code"
check "the code is in no log" sh -c '! journalctl --no-pager 2>/dev/null | grep -qF "$1"' sh "$code"
check "memory limit in force" sh -c '[ "$(systemctl show -p MemoryMax --value yuyu-node)" = 268435456 ]'
snapshot | grep -v 'yuyu-node' >/tmp/with
grep -v yuyu-node /tmp/before >/tmp/without
if diff /tmp/without /tmp/with | grep '^[<>]' | grep -vE '/etc/(passwd|shadow|group|gshadow|subuid|subgid)|/etc/systemd/system'; then no "other files as before"; else ok "other files as before"; fi

echo " Install again"
check "a used code still works for its own machine" run 0 "The node is running" "$code"
check "the node goes on" answers
check "a used code is refused with another key" other_key "$code"
check "the node goes on after that" answers
check "so does its port" run 1 "wrong, expired or used" "$code" --port 33333
sleep 3
check "with a port it was not told of" sh -c '[ "$1" = "$2" ]' sh "$(port)" "$first_port"
check "and answers" answers
mkdir /tmp/elsewhere
ln -s /tmp/elsewhere /var/lib/yuyu-node/join-code
check "a new code" run 0 "The node is running" "$(api code)"
check "which follows no link" sh -c '[ -z "$(ls -A /tmp/elsewhere)" ]'
check "same port and certificate" sh -c '[ "$1 $2" = "$3 $4" ]' sh "$(port)" "$(pin)" "$first_port" "$first_pin"
check "another port" run 0 "The node is running" "$(api code)" --port 23456
check "is used" sh -c '[ "$1" = 23456 ]' sh "$(port)"

echo " N28: upgrade"
check "nothing newer" run 0 "already the latest" upgrade
publish 0.3.0
check "to 0.3.0" run 0 "Upgraded from 0.2.0 to 0.3.0" upgrade
check "runs it" version_is 0.3.0
check "same port and certificate" sh -c '[ "$1 $2" = "$3 $4" ]' sh "$(port)" "$(pin)" 23456 "$first_pin"
check "heartbeats go on" beating
publish 0.4.0
check "one that does not start" run 1 "0.3.0 is back and running" upgrade
check "the old one runs" version_is 0.3.0
check "and answers" answers
check "cut short after the switch" cut_short 0.4.0
publish 0.3.0
check "the old one comes back" run 0 "the version from before it is back" upgrade
check "and runs" version_is 0.3.0
sleep 3
check "and answers again" answers
publish 0.2.0
check "never to an older one" run 1 "is newer than" upgrade
check "nothing left beside the program" sh -c '[ "$(ls /opt/yuyu-node/bin)" = yuyu-relay ]'

echo " Taken offline, uninstall"
api 'node?status=removed' >/dev/null
systemctl restart yuyu-node
sleep 75
check "it stops and stays so" sh -c '! systemctl is-active --quiet yuyu-node && [ "$(systemctl show -p SubState --value yuyu-node)" != auto-restart ]'
check "asks first" run 1 "add --yes" uninstall
check "uninstalls" run 0 "Uninstalled" uninstall --yes
check "twice does no harm" run 0 "no node on this machine" uninstall --yes
snapshot >/tmp/after
ports >/tmp/ports-after
if diff /tmp/before /tmp/after && diff /tmp/ports-before /tmp/ports-after; then ok "nothing left"; else no "nothing left"; fi
check "installs once more" run 0 "The node is running" "$(api code)"
check "and uninstalls" run 0 "卸载好了" uninstall --yes --lang zh
exit $bad
