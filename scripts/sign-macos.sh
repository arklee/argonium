#!/bin/bash
# Sign staged Tauri apps before smoke testing. Only replace installers after verification.
set -euo pipefail
: "${CSC_LINK:?}" "${CSC_KEY_PASSWORD:?}" "${APPLE_API_KEY_B64:?}" "${APPLE_API_KEY_ID:?}" "${APPLE_API_ISSUER:?}"
apps=$1
out=$2
version=$3
umask 077
tmp=$(mktemp -d)
chain="$tmp/signing.keychain-db"
cleanup() {
  security delete-keychain "$chain" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
printf %s "$CSC_LINK" | base64 --decode > "$tmp/cert.p12"
printf %s "$APPLE_API_KEY_B64" | base64 --decode > "$tmp/key.p8"
unset CSC_LINK APPLE_API_KEY_B64
password=$(openssl rand -hex 32)
# Keep existing keychains visible for Apple's intermediate certificates.
keychains=()
while IFS= read -r path; do
  keychains+=("$path")
done < <(security list-keychains -d user | sed -E 's/^ *"//;s/"$//')
security create-keychain -p "$password" "$chain"
security list-keychains -d user -s "$chain" "${keychains[@]}"
security set-keychain-settings -lut 7200 "$chain"
security unlock-keychain -p "$password" "$chain"
security import "$tmp/cert.p12" -k "$chain" -P "$CSC_KEY_PASSWORD" -T /usr/bin/codesign
unset CSC_KEY_PASSWORD
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$chain" >/dev/null
identity=$(security find-identity -v -p codesigning "$chain" | awk '/"Developer ID Application:/{print $2}')
[[ $identity =~ ^[A-F0-9]{40}$ ]] || { echo "Expected one valid Developer ID Application identity" >&2; exit 1; }
sign() {
  codesign --force --timestamp --sign "$identity" "$@"
}
auth=(--key "$tmp/key.p8" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")
for variant in desktop client; do
  name=Argonium
  if [[ $variant == client ]]; then name="Argonium Client"; fi
  app="$apps/$name.app"
  dmg="argonium-$variant-$version-darwin-arm64.dmg"
  if [[ $variant == desktop ]]; then
    runtime="$app/Contents/Resources/runtime"
    for tool in rg fd; do sign --options runtime "$runtime/tools/$tool"; done
    # Bun uses JavaScriptCore JIT and loads native modules.
    sign --options runtime --entitlements "$(dirname "$0")/bun-macos.plist" "$runtime/bin/bun"
  fi
  sign --options runtime "$app"
  codesign --verify --strict --deep "$app"
  stage="$tmp/$variant"
  mkdir -m 755 "$stage"
  ditto "$app" "$stage/$name.app"
  ln -s /Applications "$stage/Applications"
  hdiutil create -quiet -fs HFS+ -format UDZO -volname "$name" -srcfolder "$stage" "$tmp/$dmg"
  sign "$tmp/$dmg"
  xcrun notarytool submit "$tmp/$dmg" "${auth[@]}" --wait --output-format json > "$tmp/result.json"
  cat "$tmp/result.json"
  if [[ $(plutil -extract status raw "$tmp/result.json") != Accepted ]]; then
    xcrun notarytool log "$(plutil -extract id raw "$tmp/result.json")" "${auth[@]}"
    exit 1
  fi
  xcrun stapler staple "$tmp/$dmg"
  xcrun stapler validate "$tmp/$dmg"
  codesign --verify --strict "$tmp/$dmg"
  spctl -a -t open --context context:primary-signature -vv "$tmp/$dmg"
  spctl -a -t execute -vv "$app"
  mv "$tmp/$dmg" "$out/$dmg"
done
