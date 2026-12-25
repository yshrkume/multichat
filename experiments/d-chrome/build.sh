#!/bin/sh
# Build ProtoD.app and the probe helper into build/.
set -eu
cd "$(dirname "$0")"
[ -n "${MULTICHAT_LOCK:-}" ] || exec ../../scripts/machine-lock build -- "$PWD/build.sh" "$@"
APP=build/ProtoD.app
mkdir -p "$APP/Contents/MacOS"
xcrun swiftc -swift-version 5 -O -o "$APP/Contents/MacOS/ProtoD" Sources/ProtoD/*.swift
xcrun swiftc -swift-version 5 -O -o build/dtool Sources/dtool/main.swift
cat >"$APP/Contents/Info.plist" <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.yshrkume.multichat.proto-d</string>
<key>CFBundleName</key><string>ProtoD</string>
<key>CFBundleExecutable</key><string>ProtoD</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.0.1</string>
<key>LSMinimumSystemVersion</key><string>27.0</string>
<key>NSMicrophoneUsageDescription</key><string>通話で使います。</string>
<key>NSCameraUsageDescription</key><string>通話で使います。</string>
</dict></plist>
P
codesign --force --sign - "$APP"
