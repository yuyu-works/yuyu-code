#!/bin/sh
# Sets this server up as a Yuyu Code node, updates it, or takes it off again:
#
#   curl -fsSL https://code.anzhiyu.com/relay/node | sudo sh -s -- yn1_...
#   curl -fsSL https://code.anzhiyu.com/relay/node | sudo sh -s -- upgrade
#   curl -fsSL https://code.anzhiyu.com/relay/node | sudo sh -s -- uninstall
#
# It touches only /opt/yuyu-node, /var/lib/yuyu-node, /etc/yuyu-node.env, the yuyu-node service and
# the yuyu-node user. It installs no packages and changes no firewall. Nothing downloaded is
# unpacked or run before its signature was checked with the key below.
set -eu
umask 077

account=https://code.anzhiyu.com
downloads=https://yuyu-code-download.anzhiyu.com/relay
https_only='=https'
# The public half of the key that signs SHA256SUMS; tools/yuyu/node-key.mjs puts it here.
node_key='-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEBRarxMvPQPZQgI9nuMFc7OmFjJKJ
PgWguMTJ3bmcGrMSVNnkllj+5CnhN5cj/V5y8xQyJ7Vq9OaUQpti34nSYQ==
-----END PUBLIC KEY-----'

name=yuyu-node
root=/opt/$name
program=$root/bin/yuyu-relay
launcher=$root/bin/yuyu-node-launcher
unit_old=$root/bin/yuyu-node.service.old
data=/var/lib/$name
# The home of the node's user: no folder, since that user could leave a key to log in with in one, and
# programs for the system to run outside of the service's limits.
home=/nonexistent
env_file=/etc/$name.env
unit=/etc/systemd/system/$name.service
# How the setting starts that an owner may have changed by hand; systemd takes it with spaces too.
update_line='^[[:space:]]*KETTU_RELAY_AUTO_UPDATE[[:space:]]*='
tmp=
lang=zh
updates=on

# Every message is given twice, in Chinese and in English; --lang en picks the second.
say() {
	if [ "$lang" = en ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi
}
die() {
	if [ "$lang" = en ]; then printf 'Error: %s\n' "$2" >&2; else printf '出错了：%s\n' "$1" >&2; fi
	exit 1
}
usage() {
	say "用法：
  sh -s -- yn1_…       用安装命令里的口令装上，或者重装
  sh -s -- upgrade     换成最新版，端口和身份不变
  sh -s -- uninstall   停掉并删干净

选项：
  --port 端口        指定监听端口，1024 到 65535；不写就随机挑一个
  --no-auto-update   不让节点自己更新，要更新就自己运行 upgrade
  --yes              卸载时不再问
  --lang en          用英文显示" "Usage:
  sh -s -- yn1_...     install with the code from your install command, or install again
  sh -s -- upgrade     switch to the latest version; the port and the identity stay
  sh -s -- uninstall   stop the node and delete everything it has here

Options:
  --port PORT        listen on this port, 1024 to 65535; a random free one unless given
  --no-auto-update   keep the node from updating itself; run upgrade to update it
  --yes              do not ask before uninstalling
  --lang en          show messages in English"
}

cleanup() {
	[ -z "$tmp" ] || rm -rf "$tmp"
	rm -f "$program.new" "$launcher.new" "$env_file.new"
}

has() { command -v "$1" >/dev/null 2>&1; }

check_system() {
	[ "$(uname -s)" = Linux ] || die "只能装在 Linux 上。" "this installs on Linux only."
	[ "$(id -u)" -eq 0 ] || die "要用 root 运行，在命令里的 sh 前面加上 sudo。" "run it as root: put sudo before sh."
	if [ ! -d /run/systemd/system ] || ! has systemctl; then
		die "这台机器没有 systemd，现在装不了。" "this machine has no systemd, so a node cannot be installed on it yet."
	fi
}

check_tools() {
	case $(uname -m) in
	x86_64 | amd64) arch=amd64 ;;
	aarch64 | arm64) arch=arm64 ;;
	*) die "没有给 $(uname -m) 处理器的版本，只支持 x86_64 和 aarch64。" "there is no build for $(uname -m), only for x86_64 and aarch64." ;;
	esac
	missing=
	for tool in curl openssl tar gzip sha256sum awk sed useradd; do
		has "$tool" || missing="$missing $tool"
	done
	[ -n "$missing" ] || return 0
	packages=$(printf '%s' "$missing" | sed 's/sha256sum/coreutils/; s/awk/gawk/')
	if has apt-get; then
		packages=$(printf '%s' "$packages" | sed 's/useradd/passwd/')
		how="apt-get update && apt-get install -y$packages"
	elif has dnf; then
		packages=$(printf '%s' "$packages" | sed 's/useradd/shadow-utils/')
		how="dnf install -y$packages"
	else
		how=
	fi
	die "缺少这些程序：$missing。${how:+先运行：$how}" "these programs are missing:$missing. ${how:+Run first: $how}"
}

# Whether a TCP port has a listener, read from the kernel so that neither ss nor netstat is needed.
port_used() {
	hex=$(printf '%04X' "$1")
	cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk -v p=":$hex" '$4 == "0A" && substr($2, length($2) - 4) == p { found = 1 } END { exit !found }'
}

kept_port() {
	[ ! -f "$env_file" ] || sed -n 's/^KETTU_RELAY_LISTEN=0\.0\.0\.0:\([0-9]\{4,5\}\)$/\1/p' "$env_file" | head -n 1
}

pick_port() {
	old_port=$(kept_port)
	if [ -n "$port" ]; then
		case $port in
		*[!0-9]* | ??????* | 0*) die "--port 要写 1024 到 65535 之间的数字。" "--port takes a number from 1024 to 65535." ;;
		esac
		if [ "$port" -lt 1024 ] || [ "$port" -gt 65535 ]; then
			die "--port 要写 1024 到 65535 之间的数字。" "--port takes a number from 1024 to 65535."
		fi
	elif [ -n "$old_port" ]; then
		port=$old_port
	else
		tries=0
		while :; do
			port=$(awk -v seed="$(od -An -N4 -tu4 /dev/urandom | tr -d ' ')" 'BEGIN { srand(seed); print 20000 + int(rand() * 12001) }')
			port_used "$port" || return 0
			tries=$((tries + 1))
			[ "$tries" -lt 50 ] || die "没找到空闲端口，用 --port 指定一个。" "found no free port; name one with --port."
		done
	fi
	# The node that is there already holds its own port.
	if [ "$port" = "$old_port" ] && systemctl is-active --quiet "$name"; then return 0; fi
	if port_used "$port"; then
		die "端口 $port 已经被别的程序占用，用 --port 换一个。" "port $port is in use by another program; choose another with --port."
	fi
}

fetch() {
	curl -fsSL --proto "$https_only" --tlsv1.2 --connect-timeout 15 --max-time 900 --retry 3 -o "$2" "$1" ||
		die "下载失败：$1。检查这台机器能不能上网，过一会儿再试。" "could not download $1. Check that this machine is online and try again later."
}

# Leaves the checked programs and service file in $tmp/new, and the version in $version.
download() {
	case $node_key in
	*'no key yet'*) die "这份脚本里没有签名公钥，不能用。请从官网重新复制命令。" "this copy of the script has no signing key in it. Copy the command from the website again." ;;
	esac
	tmp=$(mktemp -d)
	trap cleanup EXIT
	trap 'exit 130' INT
	trap 'exit 143' TERM HUP
	say "正在下载并核对签名……" "Downloading, and checking the signature..."
	fetch "$downloads/latest/download/SHA256SUMS" "$tmp/SHA256SUMS"
	fetch "$downloads/latest/download/SHA256SUMS.sig" "$tmp/SHA256SUMS.sig"
	printf '%s\n' "$node_key" >"$tmp/key.pem"
	openssl dgst -sha256 -verify "$tmp/key.pem" -signature "$tmp/SHA256SUMS.sig" "$tmp/SHA256SUMS" >/dev/null 2>&1 ||
		die "签名不对，下载的东西已经删掉，什么都没有改。过一会儿再试；还不行就告诉我们。" "the signature is wrong. What was downloaded is deleted and nothing was changed. Try again later, and tell us if it stays."
	version=$(sed -n "s/^[0-9a-f]\{64\}  *\*\{0,1\}yuyu-relay-\([0-9A-Za-z.-]*\)-linux-$arch\.tar\.gz\$/\1/p" "$tmp/SHA256SUMS" | head -n 1)
	[ -n "$version" ] || die "最新版里没有给 $arch 的包。" "the latest release has no build for $arch."
	folder=yuyu-relay-$version-linux-$arch
	want=$(awk -v f="$folder.tar.gz" '$2 == f || $2 == "*" f { print $1; exit }' "$tmp/SHA256SUMS")
	fetch "$downloads/download/v$version/$folder.tar.gz" "$tmp/$folder.tar.gz"
	got=$(sha256sum "$tmp/$folder.tar.gz" | awk '{ print $1 }')
	[ "$got" = "$want" ] ||
		die "下载的包和签名里的摘要对不上，已经删掉，什么都没有改。再试一次。" "the download does not match its signed checksum. It is deleted and nothing was changed. Try again."
	tar -xzf "$tmp/$folder.tar.gz" -C "$tmp" --no-same-owner
	mv "$tmp/$folder" "$tmp/new"
	if [ ! -f "$tmp/new/yuyu-relay" ] || [ ! -f "$tmp/new/yuyu-node-launcher" ] || [ ! -f "$tmp/new/deploy/yuyu-node-launcher.service" ]; then
		die "最新版的包不含节点程序。" "the latest release does not hold the node's files."
	fi
}

# Puts the new programs beside the old ones and checks that they run here.
stage() {
	mkdir -p "$root/bin"
	chmod 0755 "$root" "$root/bin"
	install -m 0755 "$tmp/new/yuyu-relay" "$program.new"
	install -m 0755 "$tmp/new/yuyu-node-launcher" "$launcher.new"
	label "$root"
	if [ "$("$program.new" version 2>/dev/null)" != "$version" ] || [ "$("$launcher.new" version 2>/dev/null)" != "$version" ]; then
		rm -f "$program.new" "$launcher.new"
		rmdir "$root/bin" "$root" 2>/dev/null || true
		die "新程序在这台机器上跑不起来，没有换。" "the new program does not run on this machine; it was not put in place."
	fi
}

label() {
	if has selinuxenabled && selinuxenabled && has restorecon; then restorecon -RF "$@" >/dev/null 2>&1 || true; fi
}

place_unit() {
	install -m 0644 "$tmp/new/deploy/yuyu-node-launcher.service" "$unit"
	label "$unit"
	systemctl daemon-reload
}

firewall_hint() {
	if has ufw && ufw status 2>/dev/null | grep -q '^Status: active'; then
		say "  这台机器开着 ufw，运行：ufw allow $port/tcp" "  ufw is on here; run: ufw allow $port/tcp"
	elif has firewall-cmd && firewall-cmd --state >/dev/null 2>&1; then
		say "  这台机器开着 firewalld，运行：firewall-cmd --permanent --add-port=$port/tcp && firewall-cmd --reload" \
			"  firewalld is on here; run: firewall-cmd --permanent --add-port=$port/tcp && firewall-cmd --reload"
	fi
	say "  云服务器还要在厂商控制台的安全组或防火墙里放行 TCP $port。" "  On a cloud server, also allow TCP $port in the provider's security group or firewall."
}

# One field of what the node wrote for us. The node's user could write anything there, so only
# plain characters are taken.
status_field() {
	[ ! -f "$data/status" ] || [ -L "$data/status" ] || sed -n "s/^$1=\([A-Za-z0-9._:]*\)\$/\1/p" "$data/status" 2>/dev/null | head -n 1
}

explain() {
	case $1 in
	invalid_code) die "安装口令不对、过期了或者已经用过。回节点页重新复制一条安装命令。" "the install code is wrong, expired or used. Copy a new install command from your nodes page." ;;
	address_changed) die "这台机器的公网 IP 和节点原来的不同。要换机器，先在节点页下线，再重新提交。" "this machine's public IP is not the one the node had. To move it, take the node offline on your nodes page and submit it again." ;;
	address_in_use) die "这个公网 IP 已经有另一台节点在用，一个 IP 只能接一台。" "another node already uses this public IP; each address takes one." ;;
	bad_address) die "看到的来源不是公网 IPv4 地址，这台机器接不了。" "requests from this machine do not come from a public IPv4 address, so it cannot be a node." ;;
	unreachable) die "等了 10 分钟，还是连不上这台机器的 TCP $port 端口。放行以后，把同一条安装命令再跑一次。进出用不同公网 IP 的机器现在接不了。" "TCP port $port of this machine could not be reached for 10 minutes. Allow it, then run the same install command again. A machine that sends from another public IP than it receives on cannot be a node yet." ;;
	pin_mismatch) die "连到 TCP $port 的不是刚装的节点，多半是端口被别的程序或转发占了。用 --port 换一个端口再跑一次。" "something other than this node answers on TCP port $port, likely another program or a port forward. Run it again with another --port." ;;
	port_in_use) die "端口 $port 被别的程序占了，用 --port 换一个再跑一次。" "port $port is in use by another program; run it again with another --port." ;;
	invalid_request) die "这个版本的节点不被接受，过一会儿重新复制安装命令再试。" "the service does not take this version of the node. Copy the install command again later." ;;
	*) die "没有接上（${1:-unknown}）。看日志：journalctl -u $name -n 50" "the node could not join (${1:-unknown}). See the log: journalctl -u $name -n 50" ;;
	esac
}

# A node that was here before goes on when a new code is refused, and it is known by its old port.
keep_old_port() {
	if [ -z "$old_port" ] || [ "$old_port" = "$port" ]; then return 0; fi
	port=$old_port
	write_env
	systemctl restart "$name" || true
}

# Puts $tmp/env in place in one step: a full disk leaves the settings from before.
place_env() {
	install -m 0600 "$tmp/env" "$env_file.new"
	mv -f "$env_file.new" "$env_file"
	label "$env_file"
}

write_env() {
	printf 'KETTU_RELAY_NODE=%s\nKETTU_RELAY_LISTEN=0.0.0.0:%s\nKETTU_RELAY_DATA=%s\nKETTU_RELAY_AUTO_UPDATE=%s\n' "$account" "$port" "$data" "$updates" >"$tmp/env"
	place_env
}

# Leaves in $updates whether the node is to update itself, and in $updated whether it did so far. An
# owner who turned that off finds it off, whatever is run here.
choose_updates() {
	updated=
	[ ! -f "$env_file" ] || updated=$(sed -n "s/$update_line//p" "$env_file" | tail -n 1 | tr -d "\"'[:space:]")
	case $updated in
	'' | on) updated=on ;;
	*) updated=off updates=off ;;
	esac
}

# Writes $updates into the settings and leaves the others as they are.
set_updates() {
	grep -v "$update_line" "$env_file" >"$tmp/env"
	printf 'KETTU_RELAY_AUTO_UPDATE=%s\n' "$updates" >>"$tmp/env"
	place_env
}

tell_updates() {
	if [ "$updates" = on ]; then
		say "以后它会自己更新，只装官方签过名的版本。不想要的话，把 $env_file 里的 KETTU_RELAY_AUTO_UPDATE 改成 off，再运行 systemctl restart $name。" \
			"It updates itself from now on, only to official versions with our signature. If you do not want that, set KETTU_RELAY_AUTO_UPDATE=off in $env_file and run: systemctl restart $name"
	else
		say "它不会自己更新，要更新就再运行 upgrade。想改成自己更新，把 $env_file 里的 KETTU_RELAY_AUTO_UPDATE 改成 on，再运行 systemctl restart $name。" \
			"It does not update itself; run upgrade to update it. If you want it to, set KETTU_RELAY_AUTO_UPDATE=on in $env_file and run: systemctl restart $name"
	fi
}

# Follows what the node reports until it joined or gave up, which it does within its own time.
wait_for_join() {
	told=
	waited=0
	while [ "$waited" -lt 780 ]; do
		state=$(status_field state)
		reason=$(status_field error)
		case $state in
		online)
			say "" ""
			say "装好了，节点已经在运行：$(status_field address):$port（版本 $version）。" "Done. The node is running at $(status_field address):$port (version $version)."
			say "看状态：systemctl status $name　看日志：journalctl -u $name" "Status: systemctl status $name   Log: journalctl -u $name"
			return 0
			;;
		failed)
			reached=$port
			keep_old_port
			port=$reached
			explain "$reason"
			;;
		retrying)
			if [ "$told" != "$reason" ]; then
				told=$reason
				if [ "$reason" = pin_mismatch ]; then
					say "连到 TCP $port 的不是这个节点，多半是端口被别的程序或转发占了。每 20 秒再试一次……" "Something else answers on TCP port $port, likely another program or a port forward. Trying again every 20 seconds..."
				else
					say "从外面连不上这台机器的 TCP $port 端口，需要放行它：" "TCP port $port of this machine cannot be reached from outside. Allow it:"
					firewall_hint
					say "放行以后不用重来，每 20 秒会自动再试一次，最多等 10 分钟……" "No need to start over afterwards: the node tries again every 20 seconds, for 10 minutes..."
				fi
			fi
			;;
		waiting)
			if [ "$told" != waiting ]; then
				told=waiting
				say "暂时连不上账号服务，会自动再试……" "The account service cannot be reached right now; trying again..."
			fi
			;;
		esac
		if [ "$waited" -gt 15 ] && ! systemctl is-active --quiet "$name" && [ "$(systemctl show -p SubState --value "$name")" != auto-restart ]; then
			explain "$(status_field error)"
		fi
		sleep 1
		waited=$((waited + 1))
	done
	say "还没有接上，节点会在后台接着试。看日志：journalctl -u $name" "The node has not joined yet and goes on trying in the background. See the log: journalctl -u $name"
	exit 1
}

has_home() { grep -q "^$name:.*:$home:[^:]*\$" /etc/passwd; }

# An earlier install gave the user the data folder for a home. The system changes that only while
# nothing runs as that user.
move_home() { has_home || usermod --home "$home" "$name" >/dev/null 2>&1 || true; }

tell_home() {
	has_home ||
		say "没能把用户 $name 的家目录改成 $home，不影响节点运行。看看还有什么在用这个用户：ps -u $name" \
			"The home of the user $name could not be changed to $home; the node runs all the same. See what else runs as that user: ps -u $name"
}

restart_node() {
	if has_home; then
		systemctl restart "$name"
		return
	fi
	# This goes on when the script is cut short, or the node would stay down.
	(
		trap '' HUP INT TERM
		systemctl stop "$name" || true
		move_home
		systemctl start "$name"
	) &
	wait $!
}

install_node() {
	case $code in
	yn1_*[!A-Za-z0-9_-]*) die "安装口令的样子不对，重新复制整条命令。" "the install code is malformed; copy the whole command again." ;;
	esac
	[ "${#code}" -eq 47 ] || die "安装口令的长度不对，重新复制整条命令。" "the install code is cut short or too long; copy the whole command again."
	check_tools
	pick_port
	download
	stage

	id "$name" >/dev/null 2>&1 ||
		useradd --system --user-group --no-create-home --home-dir "$home" --shell "$(command -v nologin || echo /usr/sbin/nologin)" "$name"
	install -d -m 0700 -o "$name" -g "$name" "$data"
	choose_updates
	write_env
	printf '%s\n' "$code" >"$tmp/code"
	systemctl stop "$name" 2>/dev/null || true
	move_home
	# The node's user owns that folder and may have left anything there, folders and links too. Neither
	# rm nor install -T follows one.
	rm -rf "$data/status" "$data/join-code"
	install -T -m 0600 -o "$name" -g "$name" "$tmp/code" "$data/join-code"
	rm -f "$tmp/code"
	rm -f "$program.old" "$launcher.old" "$unit_old"
	mv -f "$launcher.new" "$launcher"
	mv -f "$program.new" "$program"
	place_unit
	label "$data"
	systemctl reset-failed "$name" 2>/dev/null || true
	systemctl enable "$name" >/dev/null 2>&1
	systemctl restart "$name" || explain ""
	say "程序已经装好，正在接入，端口 $port……" "The program is installed; joining on port $port..."
	tell_updates
	tell_home
	wait_for_join
}

# Whether the service stays up and answers on its port.
healthy() {
	tries=0
	while [ "$tries" -lt 20 ]; do
		sleep 1
		tries=$((tries + 1))
		pid=$(systemctl show -p MainPID --value "$name")
		[ "${pid:-0}" != 0 ] || continue
		# Any answer will do: 400 for a hello without a nonce. The certificate is the node's own.
		status=$(curl -sk --noproxy '*' --max-time 3 -o /dev/null -w '%{http_code}' "https://127.0.0.1:$port/v1/node/hello" || true)
		[ "$status" = 400 ] || continue
		sleep 3
		[ "$(systemctl show -p MainPID --value "$name")" != "$pid" ] || return 0
	done
	return 1
}

# replace <from> <to> is mv, which can refuse two names of one file. That is what they are while
# nothing took the place of what was kept.
replace() {
	if [ "$1" -ef "$2" ]; then rm -f "$1"; else mv -f "$1" "$2"; fi
}

# Puts what was kept before an upgrade back in place. It can be cut short and run again: the
# program, whose copy says that there is something to put back, comes last.
put_back() {
	[ ! -f "$unit_old" ] || install -m 0644 "$unit_old" "$unit"
	if [ -f "$launcher.old" ]; then
		ln -f "$launcher.old" "$launcher.new"
		replace "$launcher.new" "$launcher"
	else
		# The version from before had none.
		rm -f "$launcher"
	fi
	replace "$program.old" "$program"
	rm -f "$unit_old" "$launcher.old"
	label "$root" "$unit"
	systemctl daemon-reload
}

# An upgrade cut short, as by a closed terminal, leaves the old program beside a new one that was
# never seen to work. The old one comes back before anything else.
recover() {
	[ -f "$program.old" ] || return 0
	if ! "$program.old" version >/dev/null 2>&1; then
		rm -f "$program.old" "$unit_old" "$launcher.old"
		return 0
	fi
	put_back
	say "上次升级没有做完，先换回了原来的版本。" "The last upgrade was cut short; the version from before it is back."
	# A node its owner stopped stays so.
	[ "$(systemctl show -p ActiveState --value "$name")" != inactive ] || return 0
	systemctl reset-failed "$name" 2>/dev/null || true
	systemctl restart "$name" || true
}

upgrade_node() {
	port=$(kept_port)
	if [ ! -x "$program" ] || [ -z "$port" ]; then
		die "这台机器上没有装节点。" "there is no node on this machine."
	fi
	recover
	check_tools
	download
	choose_updates
	old=$("$program" version 2>/dev/null || true)
	# A node from before the launcher gets it, whatever version it is.
	if [ "$old" = "$version" ] && [ "$("$launcher" version 2>/dev/null || true)" = "$version" ]; then
		if [ "$updates" != "$updated" ] || ! has_home; then
			set_updates
			if systemctl is-active --quiet "$name"; then restart_node; else move_home; fi
		fi
		say "已经是最新版 $version。" "Version $version is already the latest."
		tell_updates
		tell_home
		return 0
	fi
	if [ -n "$old" ] && [ "$old" != "$version" ] && [ "$(printf '%s\n%s\n' "$old" "$version" | sort -V | tail -n 1)" = "$old" ]; then
		die "这台机器上的 $old 比下载到的 $version 还新，没有换。" "the installed $old is newer than the $version offered; nothing was changed."
	fi
	stage
	set_updates
	running=no
	if systemctl is-active --quiet "$name"; then running=yes; fi
	cp -p "$unit" "$unit_old"
	rm -f "$launcher.old"
	[ ! -f "$launcher" ] || ln "$launcher" "$launcher.old"
	# This link comes last and in one step: while it is there, all that was kept is whole.
	ln -f "$program" "$program.old"
	mv -f "$launcher.new" "$launcher"
	mv -f "$program.new" "$program"
	place_unit
	if [ "$running" = no ]; then
		move_home
		rm -f "$program.old" "$launcher.old" "$unit_old"
		say "已经换成 $version。节点原来就没在运行，没有启动它。" "Switched to $version. The node was not running before, so it was not started."
		tell_updates
		tell_home
		return 0
	fi
	if restart_node && healthy; then
		rm -f "$program.old" "$launcher.old" "$unit_old"
		say "已经从 ${old:-旧版} 升级到 $version，节点在运行。" "Upgraded from ${old:-the old version} to $version; the node is running."
		tell_updates
		tell_home
		return 0
	fi
	put_back
	systemctl reset-failed "$name" 2>/dev/null || true
	systemctl restart "$name" || true
	if healthy; then
		die "新版 $version 起不来，已经换回 ${old:-旧版}，节点照常运行。" "version $version did not start, so ${old:-the old version} is back and running."
	fi
	die "新版 $version 起不来，换回 ${old:-旧版} 以后也没有恢复。看日志：journalctl -u $name -n 50" "version $version did not start, and ${old:-the old version} does not run either. See the log: journalctl -u $name -n 50"
}

uninstall_node() {
	if [ ! -e "$root" ] && [ ! -e "$data" ] && [ ! -e "$env_file" ] && [ ! -e "$unit" ] && ! id "$name" >/dev/null 2>&1; then
		say "这台机器上没有装节点，不用卸载。" "There is no node on this machine."
		return 0
	fi
	if [ "$yes" = no ]; then
		say "会停掉节点，删除它的程序、设置、身份和用户。以后要再接入，得有新的安装命令。" "This stops the node and deletes its program, settings, identity and user. Joining again takes a new install command."
		# Standard input is this script, so the answer comes from the terminal.
		if ! (: </dev/tty) 2>/dev/null; then
			die "这里没法问你，确定要卸载就加上 --yes。" "there is no terminal to ask on; add --yes to go ahead."
		fi
		if [ "$lang" = en ]; then printf 'Uninstall? [y/N] '; else printf '确定卸载吗？[y/N] '; fi
		read -r reply </dev/tty || reply=
		case $reply in
		y | Y | yes | YES) ;;
		*)
			say "没有卸载。" "Nothing was changed."
			return 0
			;;
		esac
	fi
	systemctl disable --now "$name" >/dev/null 2>&1 || true
	rm -f "$unit"
	systemctl daemon-reload
	systemctl reset-failed "$name" 2>/dev/null || true
	rm -rf "$root" "$data" "$env_file"
	if id "$name" >/dev/null 2>&1; then userdel "$name" || true; fi
	if grep -q "^$name:" /etc/group 2>/dev/null; then groupdel "$name" || true; fi
	say "卸载好了。如果给它放行过端口，可以关掉；不再提供节点的话，到节点页把它下线。" "Uninstalled. If you allowed a port for it, you can close it again. If you are done with the node, take it offline on your nodes page."
}

main() {
	action=
	code=
	port=
	yes=no
	while [ $# -gt 0 ]; do
		case $1 in
		yn1_*) action=install code=$1 ;;
		upgrade | uninstall) action=$1 ;;
		--port)
			[ $# -ge 2 ] || die "--port 后面要写端口。" "--port needs a port."
			port=$2
			shift
			;;
		--lang)
			[ $# -ge 2 ] || die "--lang 后面写 zh 或 en。" "--lang takes zh or en."
			lang=$2
			shift
			;;
		--no-auto-update) updates=off ;;
		--yes) yes=yes ;;
		-h | --help)
			usage
			exit 0
			;;
		*)
			usage >&2
			exit 2
			;;
		esac
		shift
	done
	if [ -z "$action" ]; then
		usage >&2
		exit 2
	fi
	check_system
	"${action}_node"
}

# Last, so that a download cut short runs nothing.
main "$@"
