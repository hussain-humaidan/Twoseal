#!/bin/bash
# Builds dist/Twoseal.app, the .dmg installer, the source zip and their checksums.
# Needs Xcode command line tools and Node 24 or newer. Set SIGN_ID to a "Developer ID Application"
# identity to sign for distribution; without it the app is ad-hoc signed and macOS warns users.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p 'require("./package.json").version')
NODE=v26.15.1
SHA_arm64=61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515
SHA_x64=e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32
SIGN_ID=${SIGN_ID:--}
W=build; APP=dist/Twoseal.app; C=$APP/Contents
rm -rf dist "$W/stage"; mkdir -p "$W" "$C"/{MacOS,Helpers,Resources/app} "$W/stage/dmg"

# The Node.js runtime from nodejs.org, checked against pinned checksums.
for a in arm64 x64; do
  t=node-$NODE-darwin-$a; v=SHA_$a
  [ -f "$W/$t.tar.gz" ] || curl -fsSL -o "$W/$t.tar.gz" "https://nodejs.org/dist/$NODE/$t.tar.gz"
  echo "${!v}  $W/$t.tar.gz" | shasum -a 256 -c -
  tar xzf "$W/$t.tar.gz" -C "$W" "$t/bin/node" "$t/LICENSE"
done
lipo -create "$W"/node-$NODE-darwin-{arm64,x64}/bin/node -output "$C/Helpers/node"
cp "$W/node-$NODE-darwin-arm64/LICENSE" "$C/Resources/NODE-LICENSE.txt"

swift_build() { # OUT ARGS...
  local out=$1; shift
  for a in arm64 x86_64; do swiftc -O -target $a-apple-macosx13.5 "$@" -o "$W/stage/$a" & done
  wait; lipo -create "$W"/stage/{arm64,x86_64} -output "$out"; rm "$W"/stage/{arm64,x86_64}
}
swift_build "$C/MacOS/Twoseal" -parse-as-library mac/TwosealApp.swift
swift_build "$C/Helpers/twoseal-mac" native/twoseal-mac.swift

swiftc scripts/icon.swift -o "$W/icon"; sed 's/width="18" height="18" viewBox/width="576" height="576" viewBox/' branding/menubar.svg > "$W/stage/menubar-large.svg"
"$W/icon" branding/logo.svg "$W/stage" "$W/stage/menubar-large.svg"
iconutil -c icns "$W/stage/Twoseal.iconset" -o "$C/Resources/Twoseal.icns"
cp "$W/stage/menubar.png" "$W/stage/menubar@2x.png" "$C/Resources/"

cp -R src config package.json package-lock.json "$C/Resources/app/"
(cd "$C/Resources/app" && npm ci --omit=dev --ignore-scripts --silent)
cat > "$C/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>app.twoseal.mac</string>
<key>CFBundleName</key><string>Twoseal</string>
<key>CFBundleExecutable</key><string>Twoseal</string>
<key>CFBundleIconFile</key><string>Twoseal</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$VERSION</string>
<key>CFBundleVersion</key><string>$VERSION</string>
<key>LSMinimumSystemVersion</key><string>13.5</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
<key>NSDownloadsFolderUsageDescription</key><string>Claude and ChatGPT share files in one folder there, called Twoseal Shared. Twoseal uses nothing else in Downloads.</string>
<key>NSAppleEventsUsageDescription</key><string>Twoseal uses this only for Finder and browser actions that you allow.</string>
</dict></plist>
P

# The Node.js binary keeps its own signature. Everything else is signed here.
OPTS=(--force --sign "$SIGN_ID"); [ "$SIGN_ID" = - ] || OPTS+=(--options runtime --timestamp)
codesign "${OPTS[@]}" "$C/Helpers/twoseal-mac"
codesign "${OPTS[@]}" "$APP"
codesign --verify --deep --strict "$APP"

cp -R "$APP" "$W/stage/dmg/"; ln -s /Applications "$W/stage/dmg/Applications"; cp docs/INSTALL.txt "$W/stage/dmg/Read me first.txt"
hdiutil create -quiet -volname Twoseal -srcfolder "$W/stage/dmg" -format UDZO -ov "dist/Twoseal-$VERSION.dmg"

S="$W/stage/twoseal-$VERSION"; mkdir -p "$S"
cp -R src test native mac scripts config docs branding package.json package-lock.json README.md .gitignore "$S/"
find "$S" -name .DS_Store -delete
(cd "$W/stage" && zip -qrX "../../dist/twoseal-$VERSION-source.zip" "twoseal-$VERSION")
(cd dist && shasum -a 256 *.dmg *.zip > SHA256SUMS.txt)
ls -lh dist
