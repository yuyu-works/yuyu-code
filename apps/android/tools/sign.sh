#!/bin/sh
# Signs the release build with the release key into build/release: YuyuCode.apk with apksigner and
# YuyuCode.aab with jarsigner. KEYSTORE is the keystore's path, KEYSTORE_PASSWORD its password.
set -eu
cd "$(dirname "$0")/.."
: "${KEYSTORE:?}" "${KEYSTORE_PASSWORD:?}" "${ANDROID_HOME:?}"
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -n 1)
out=build/release
mkdir -p "$out"

"$tools/zipalign" -f -p 4 app/build/outputs/apk/release/app-release-unsigned.apk "$out/aligned.apk"
"$tools/apksigner" sign --ks "$KEYSTORE" --ks-key-alias kettu --ks-pass env:KEYSTORE_PASSWORD \
  --v4-signing-enabled false --out "$out/YuyuCode.apk" "$out/aligned.apk"
rm "$out/aligned.apk"
"$tools/apksigner" verify "$out/YuyuCode.apk"

cp app/build/outputs/bundle/release/app-release.aab "$out/YuyuCode.aab"
jarsigner -keystore "$KEYSTORE" -storepass:env KEYSTORE_PASSWORD "$out/YuyuCode.aab" kettu
jarsigner -verify "$out/YuyuCode.aab" >/dev/null
