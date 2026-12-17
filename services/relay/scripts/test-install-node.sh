#!/bin/sh
# Installs, installs again, upgrades and uninstalls a node with install-node.sh in a container with
# systemd, one image after another, against the account service in memory:
#
#   scripts/test-install-node.sh ubuntu:24.04 rockylinux:9
#
# Needs docker, go, openssl and the right to run privileged containers. Every key is made here.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
container=
cleanup() {
	[ -z "$container" ] || docker rm -f "$container" >/dev/null
	rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

arch=$(docker version --format '{{.Server.Arch}}')
t=$work/test
mkdir -p "$t/site" "$work/ctx"
build() { CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -trimpath "$@"; }
build -o "$t/serve" ./internal/node/fakeapi/serve
openssl ecparam -name prime256v1 -genkey -noout -out "$work/key.pem"
openssl ec -in "$work/key.pem" -pubout -out "$work/public.pem" 2>/dev/null

# release <version> lays a signed release out in $t/<version>, as the download service has it.
release() {
	name=yuyu-relay-$1-linux-$arch
	mkdir -p "$work/$name/deploy" "$t/$1/latest/download" "$t/$1/download/v$1"
	cp deploy/yuyu-node.service "$work/$name/deploy/"
	COPYFILE_DISABLE=1 tar -C "$work" -czf "$t/$1/download/v$1/$name.tar.gz" "$name"
	(cd "$t/$1/download/v$1" && openssl dgst -sha256 -r "$name.tar.gz" | sed 's/ \*/  /') >"$t/$1/latest/download/SHA256SUMS"
	openssl dgst -sha256 -sign "$work/key.pem" -out "$t/$1/latest/download/SHA256SUMS.sig" "$t/$1/latest/download/SHA256SUMS"
}
for version in 0.2.0 0.3.0; do
	mkdir -p "$work/yuyu-relay-$version-linux-$arch"
	build -ldflags "-s -w -X main.version=$version" -o "$work/yuyu-relay-$version-linux-$arch/yuyu-relay" ./cmd/yuyu-relay
	release $version
done
# One that says its version and does not run.
mkdir -p "$work/yuyu-relay-0.4.0-linux-$arch"
printf '#!/bin/sh\n[ "${1-}" = version ] && echo 0.4.0 && exit 0\nexit 1\n' >"$work/yuyu-relay-0.4.0-linux-$arch/yuyu-relay"
chmod 755 "$work/yuyu-relay-0.4.0-linux-$arch/yuyu-relay"
release 0.4.0

# The script as it ships but for its addresses and its key.
awk -v key="$work/public.pem" '
	/^account=/ { print "account=http://127.0.0.1:8080"; next }
	/^downloads=/ { print "downloads=http://127.0.0.1:8080/relay"; next }
	/^https_only=/ { print "https_only==http"; next }
	/^node_key=/ { printf "node_key=\047"; sep = ""; while ((getline line < key) > 0) { printf "%s%s", sep, line; sep = "\n" } print "\047"; skip = 1; next }
	skip { if (/END PUBLIC KEY/) skip = 0; next }
	{ print }' install-node.sh >"$t/install.sh"
cp scripts/test-install-node-guest.sh "$t/guest.sh"

cat >"$work/ctx/Dockerfile" <<'DOCKER'
ARG IMAGE
FROM ${IMAGE}
# Debian 11's updates have left the mirrors: its image names the snapshot that still has them.
RUN if grep -qs 'VERSION_ID="11"' /etc/os-release; then \
      sed -i -e '/^deb /d' -e 's/^# deb /deb [check-valid-until=no] /' /etc/apt/sources.list; \
    fi; \
    if command -v apt-get >/dev/null; then \
      apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends systemd systemd-sysv curl ca-certificates openssl procps util-linux passwd; \
    else \
      $(command -v dnf || command -v microdnf || command -v yum) install -y systemd $(command -v curl >/dev/null || echo curl) openssl tar gzip gawk sed procps-ng util-linux shadow-utils findutils diffutils; \
    fi
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
DOCKER

failed=
for image in "$@"; do
	echo "== $image"
	tag=yuyu-node-test:$(echo "$image" | tr '/:' '--')
	docker build -q --build-arg "IMAGE=$image" -t "$tag" "$work/ctx" >/dev/null || { failed="$failed $image"; continue; }
	container=$(docker run -d --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock "$tag" /sbin/init)
	docker cp -q "$t" "$container:/test"
	docker exec "$container" sh -c 'for i in $(seq 60); do [ "$(systemctl is-system-running 2>/dev/null)" = starting ] || [ ! -d /run/systemd/system ] || exit 0; sleep 1; done'
	docker exec "$container" sh /test/guest.sh || failed="$failed $image"
	docker rm -f "$container" >/dev/null
	container=
	docker rmi "$tag" >/dev/null
done
[ -z "$failed" ] || { echo "failed:$failed"; exit 1; }
