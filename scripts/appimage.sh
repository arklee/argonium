#!/usr/bin/env bash
# Reuse the Tauri DEB layout and system WebKitGTK on both Linux architectures.
set -euo pipefail
arch=$(uname -m)
case "$arch" in
  aarch64)
    tool_hash=f0837e7448a0c1e4e650a93bb3e85802546e60654ef287576f46c71c126a9158
    runtime_hash=00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444 ;;
  x86_64)
    tool_hash=ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0
    runtime_hash=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d ;;
  *) echo "Unsupported CPU $arch" >&2; exit 1 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
base=https://github.com/AppImage
curl --retry 3 -fsSL "$base/appimagetool/releases/download/1.9.1/appimagetool-$arch.AppImage" -o "$work/tool"
curl --retry 3 -fsSL "$base/type2-runtime/releases/download/20251108/runtime-$arch" -o "$work/runtime"
printf '%s  %s\n' "$tool_hash" "$work/tool" "$runtime_hash" "$work/runtime" | sha256sum -c -
chmod +x "$work/tool"
app=$work/Argonium.AppDir
dpkg-deb -x "$1" "$app"
# Each variant has a single launcher. Keep its desktop entry and icon in sync.
launchers=("$app"/usr/bin/*)
[[ ${#launchers[@]} == 1 && -x ${launchers[0]} ]]
printf '#!/bin/sh\nexec "$APPDIR/usr/bin/%s" "$@"\n' "$(basename "${launchers[0]}")" > "$app/AppRun"
chmod +x "$app/AppRun"
cp "$app"/usr/share/applications/*.desktop "$app/"
icon=$(sed -n 's/^Icon=//p' "$app"/*.desktop)
[[ -n "$icon" && "$icon" != */* ]]
cp "$app"/usr/share/icons/hicolor/128x128/apps/*.png "$app/$icon.png"
ARCH=$arch "$work/tool" --appimage-extract-and-run --runtime-file "$work/runtime" "$app" "$2"
