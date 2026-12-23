#!/bin/sh
# Builds yuyu-relay for every system as services/relay/.github/workflows/release.yml does, with the
# version of the app it is released with:
#
#   tools/yuyu/package-relay.sh <version> <new folder>
#
# The folder gets no SHA256SUMS here: release.mjs makes it, and signs it for install-node.sh. To
# release the relay alone, make it there and sign it with node-key.mjs, as README.md says.
set -eu
version=$1
mkdir "$2"
out=$(cd "$2" && pwd)
cd "$(dirname "$0")/../../services/relay"
scripts/notices.sh | diff -u THIRD_PARTY_NOTICES.txt -
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64; do
	os=${target%/*} arch=${target#*/}
	name=yuyu-relay-$version-$os-$arch
	bin=yuyu-relay
	[ "$os" != windows ] || bin=yuyu-relay.exe
	mkdir -p "$work/$name/docs"
	CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath \
		-ldflags "-s -w -X main.version=$version" -o "$work/$name/$bin" ./cmd/yuyu-relay
	if [ "$os" = linux ]; then
		CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath \
			-ldflags "-s -w -X main.version=$version" -o "$work/$name/yuyu-node-launcher" ./cmd/yuyu-node-launcher
	fi
	cp LICENSE THIRD_PARTY_NOTICES.txt README.md README.en.md "$work/$name/"
	cp docs/deploy.md docs/deploy.zh-CN.md "$work/$name/docs/"
	if [ "$os" = windows ]; then
		(cd "$work" && zip -qr "$out/$name.zip" "$name")
	else
		mkdir "$work/$name/deploy"
		cp deploy/yuyu-relay.service deploy/yuyu-node.service deploy/yuyu-node-launcher.service "$work/$name/deploy/"
		# macOS tar would add AppleDouble files for extended attributes.
		COPYFILE_DISABLE=1 tar -C "$work" -czf "$out/$name.tar.gz" "$name"
	fi
done
