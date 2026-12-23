#!/bin/sh
# Installs, updates and uninstalls nodes with install-node.sh in containers with systemd, one image
# after another, against the account service in memory:
#
#   scripts/test-install-node.sh ubuntu:24.04 rockylinux:9
#
# Each part of test-install-node-guest.sh gets a container of its own, and they run side by side;
# PARTS="install update" picks some. The part "taken", in which somebody has taken the node's program
# over, runs on Ubuntu 24.04 alone. Needs docker, go, openssl, curl, the history of this repository
# and the right to run privileged containers. Every key is made here. With CACHE=<folder>, the
# published releases it downloads stay there for the next time.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
cleanup() {
	cat "$work"/container.* 2>/dev/null | xargs -r docker rm -fv >/dev/null 2>&1 || true
	rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

arch=$(docker version --format '{{.Server.Arch}}')
t=$work/test
mkdir -p "$t/site" "$work/ctx"
openssl ecparam -name prime256v1 -genkey -noout -out "$work/key.pem"
openssl ec -in "$work/key.pem" -pubout -out "$work/public.pem" 2>/dev/null

# The programs are the ones that ship, but for the key and for times too long to wait for here.
cat >"$work/timing.go" <<'GO'
package launch

import "time"

const (
	tries          = 3
	firstHeartbeat = 10 * time.Second
	proven         = 15 * time.Second
	patience       = 3 * time.Second
)
GO
sed -e 's/max(asked, 10)/max(asked, 1)/' -e 's/{&t.Jitter, 5 \* time.Second}/{\&t.Jitter, 100 * time.Millisecond}/' \
	-e 's/{&t.UpdateRetry, 5 \* time.Minute}/{\&t.UpdateRetry, 5 * time.Second}/' internal/node/node.go >"$work/node.go"
[ "$(diff internal/node/node.go "$work/node.go" | grep -c '^>')" = 3 ] || {
	echo "the times in node.go are written in another way now" >&2
	exit 1
}
printf '{"Replace":{"%s":"%s","%s":"%s","%s":"%s"}}' "$PWD/internal/launch/key.pem" "$work/public.pem" \
	"$PWD/internal/launch/timing.go" "$work/timing.go" "$PWD/internal/node/node.go" "$work/node.go" >"$work/overlay.json"
build() { CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -trimpath -overlay "$work/overlay.json" "$@"; }
build -o "$t/serve" ./internal/node/fakeapi/serve
build -o "$t/reach" ./internal/node/fakeapi/reach
# The same for the other kind of program that the processor runs.
case $arch in amd64) other=386 ;; arm64) other=arm ;; esac
CGO_ENABLED=0 GOOS=linux GOARCH=$other go build -trimpath -o "$t/reach-32" ./internal/node/fakeapi/reach

# release <version> <archive> signs a release and lays it out in $t/<version>, as the download
# service has it.
release() {
	files=$t/$1/download/v$1
	mkdir -p "$files" "$t/$1/latest/download"
	cp "$2" "$files/yuyu-relay-$1-linux-$arch.tar.gz"
	(cd "$files" && openssl dgst -sha256 -r "yuyu-relay-$1-linux-$arch.tar.gz" | sed 's/ \*/  /') >"$work/sums"
	mv "$work/sums" "$files/SHA256SUMS"
	openssl dgst -sha256 -sign "$work/key.pem" -out "$files/SHA256SUMS.sig" "$files/SHA256SUMS"
	cp "$files/SHA256SUMS" "$files/SHA256SUMS.sig" "$t/$1/latest/download/"
}
# made <version> [script] releases a version of this checkout, with a script for its program if given.
made() {
	name=yuyu-relay-$1-linux-$arch
	mkdir -p "$work/$name/deploy"
	cp deploy/yuyu-node.service deploy/yuyu-node-launcher.service "$work/$name/deploy/"
	build -ldflags "-s -w -X main.version=$1" -o "$work/$name/yuyu-node-launcher" ./cmd/yuyu-node-launcher
	if [ $# -gt 1 ]; then
		printf '#!/bin/sh\n[ "${1-}" = version ] && echo %s && exit 0\n%s\n' "$1" "$2" >"$work/$name/yuyu-relay"
		chmod 755 "$work/$name/yuyu-relay"
	else
		build -ldflags "-s -w -X main.version=$1" -o "$work/$name/yuyu-relay" ./cmd/yuyu-relay
	fi
	COPYFILE_DISABLE=1 tar -C "$work" -czf "$work/$name.tar.gz" "$name"
	release "$1" "$work/$name.tar.gz"
}
for version in 0.3.0 0.4.0 0.6.0 0.7.0; do made $version; done
# One from before the launcher.
name=yuyu-relay-0.2.9-linux-$arch
mkdir -p "$work/$name/deploy"
cp "$work/yuyu-relay-0.3.0-linux-$arch/yuyu-relay" "$work/$name/"
cp deploy/yuyu-node.service "$work/$name/deploy/"
COPYFILE_DISABLE=1 tar -C "$work" -czf "$work/$name.tar.gz" "$name"
release 0.2.9 "$work/$name.tar.gz"
# One that ends as soon as it starts, and one that asks not to be started again.
made 0.5.0 'exit 1'
made 0.5.1 'exit 78'

# local_script <install-node.sh> is that script as it ships, but for its addresses and its key.
local_script() {
	awk -v key="$work/public.pem" '
		/^account=/ { print "account=http://127.0.0.1:8080"; next }
		/^downloads=/ { print "downloads=http://127.0.0.1:8080/relay"; next }
		/^https_only=/ { print "https_only==http"; next }
		/^node_key=/ { printf "node_key=\047"; sep = ""; while ((getline line < key) > 0) { printf "%s%s", sep, line; sep = "\n" } print "\047"; skip = 1; next }
		skip { if (/END PUBLIC KEY/) skip = 0; next }
		{ print }' "$1"
}
local_script install-node.sh >"$t/install.sh"
cp scripts/test-install-node-guest.sh "$t/guest.sh"

# What nodes were set up with before there was a launcher: the script of that time, and the programs
# as they were published. They are checked like the script checks them, and signed anew.
parts=${PARTS:-install update fail disk old}
case $parts in
*old*)
	git show 704583395e88892cebedfef1c34bec52938f2cf3:./install-node.sh >"$work/install-old.sh"
	local_script "$work/install-old.sh" >"$t/install-old.sh"
	sed -n "/^node_key='/,/END PUBLIC KEY/p" install-node.sh | tr -d "'" | sed 's/^node_key=//' >"$work/official.pem"
	downloads=$(sed -n 's/^downloads=//p' install-node.sh)
	cache=${CACHE:-$work/cache}
	for version in 0.2.2 0.2.5 0.2.8; do
		mkdir -p "$cache/$version"
		name=yuyu-relay-$version-linux-$arch.tar.gz
		for file in SHA256SUMS SHA256SUMS.sig "$name"; do
			[ -f "$cache/$version/$file" ] && continue
			curl -fsSL --retry 3 --max-time 300 -o "$cache/$version/$file.$$" "$downloads/download/v$version/$file"
			mv "$cache/$version/$file.$$" "$cache/$version/$file"
		done
		openssl dgst -sha256 -verify "$work/official.pem" -signature "$cache/$version/SHA256SUMS.sig" "$cache/$version/SHA256SUMS" >/dev/null
		[ "$(openssl dgst -sha256 -r "$cache/$version/$name" | cut -d ' ' -f 1)" = "$(awk -v f="$name" '$2 == f { print $1 }' "$cache/$version/SHA256SUMS")" ]
		release $version "$cache/$version/$name"
	done
	;;
esac

cat >"$work/ctx/Dockerfile" <<'DOCKER'
ARG IMAGE
FROM ${IMAGE}
# With these, somebody can log in, and ask the system to go on running their programs.
ARG LOGINS
# Debian 11's updates have left the mirrors: its image names the snapshot that still has them.
RUN if grep -qs 'VERSION_ID="11"' /etc/os-release; then \
      sed -i -e '/^deb /d' -e 's/^# deb /deb [check-valid-until=no] /' /etc/apt/sources.list; \
    fi; \
    if command -v apt-get >/dev/null; then \
      apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends systemd systemd-sysv curl ca-certificates openssl procps util-linux passwd ${LOGINS}; \
    else \
      $(command -v dnf || command -v microdnf || command -v yum) install -y systemd $(command -v curl >/dev/null || echo curl) openssl tar gzip gawk sed procps-ng util-linux shadow-utils findutils diffutils; \
    fi
# Of no use here. The first holds up the start until it has the package lists. The others watch files,
# and fs.inotify.max_user_instances is for all containers together.
RUN for unit in dnf-makecache.timer getty.target systemd-resolved.service systemd-timesyncd.service \
      systemd-ask-password-console.path systemd-ask-password-wall.path $([ -n "${LOGINS}" ] || echo systemd-logind.service); do \
      ln -sf /dev/null /etc/systemd/system/$unit; \
    done
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
DOCKER

failed=
for image in "$@"; do
	echo "== $image"
	tag=yuyu-node-test:$(echo "$image" | tr '/:' '--')
	docker build -q --build-arg "IMAGE=$image" -t "$tag" "$work/ctx" >/dev/null || { failed="$failed $image"; continue; }
	own=$parts tags=$tag
	if [ -z "${PARTS-}" ] && [ "$image" = ubuntu:24.04 ]; then own="$parts taken"; fi
	case $own in
	*taken*)
		tags="$tag $tag-logins"
		docker build -q --build-arg "IMAGE=$image" --build-arg "LOGINS=dbus polkitd libpam-systemd openssh-server openssh-client" \
			-t "$tag-logins" "$work/ctx" >/dev/null || { failed="$failed $image"; continue; }
		;;
	esac
	for part in $own; do
		volume= from=$tag
		[ "$part" != taken ] || from=$tag-logins
		# One part has the nodes' data on the host's file system, the others on the container's layers.
		[ "$part" != update ] || volume='-v /var/lib'
		container=$(docker run -d --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock $volume "$from" /sbin/init)
		echo "$container" >"$work/container.$part"
		(
			docker cp -q "$t" "$container:/test"
			docker exec "$container" sh -c 'for i in $(seq 60); do case $(systemctl is-system-running 2>/dev/null) in running | degraded) exit 0 ;; esac; sleep 1; done; exit 1' ||
				{ echo "  FAIL  systemd did not start for $part"; exit; }
			docker exec "$container" sh /test/guest.sh "$part" && touch "$work/passed.$part"
		) >"$work/log.$part" 2>&1 &
	done
	wait
	for part in $own; do
		cat "$work/log.$part"
		[ -e "$work/passed.$part" ] || failed="$failed $image($part)"
		docker rm -fv "$(cat "$work/container.$part")" >/dev/null
		rm -f "$work/container.$part" "$work/passed.$part" "$work/log.$part"
	done
	docker rmi $tags >/dev/null
done
[ -z "$failed" ] || { echo "failed:$failed"; exit 1; }
