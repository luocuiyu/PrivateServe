#!/bin/sh
set -eu
test "$PWD" = /opt/privateserve
test "$(dpkg --print-architecture)" = amd64
upstream=$(node -p "require('./package.json').version")
preview=3
name=privateserve-desktop
root=/tmp/desktop-package
app=$root/usr/lib/$name
doc=$root/usr/share/doc/$name
install -d "$app/gateway" "$doc" "$root/DEBIAN" "$root/usr/bin" /out
cp -R . "$app/gateway/"
rm "$app/gateway/linux/check.mjs" "$app/gateway/linux/prepare.mjs"
find "$app/gateway/" -type f -exec chmod 0644 {} +
chmod 0755 "$app/gateway/bohr"
install -m 0755 /usr/local/bin/node "$app/node"
install -m 0755 /tmp/cc-panel "$app/cc-panel"
node -e 'const pkg = require("./package.json"); pkg.linuxPreview = Number(process.argv[1]); console.log(JSON.stringify(pkg))' "$preview" > "$app/gateway/package.json"
cp -R /electron/. "$app/"
chmod 0755 "$app/electron" "$app/chrome_crashpad_handler"
chmod 4755 "$app/chrome-sandbox"
install -d "$app/resources/app"
install -m 0644 /desktop/*.cjs /desktop/*.html /desktop/tray.png "$app/resources/app/"
sed -i 's/当前 Windows 用户/当前 Linux 用户/g' "$app/resources/app/quwork-login.cjs"
printf '{"name":"privateserve-desktop","version":"%s","productName":"PrivateServe","main":"main.cjs"}\n' "$upstream" > "$app/resources/app/package.json"
for file in "$app/resources/app/"*.cjs; do node --check "$file"; done
ln -s "/usr/lib/$name/electron" "$root/usr/bin/$name"
install -Dm 0644 /desktop/privateserve.desktop "$root/usr/share/applications/$name.desktop"
install -Dm 0644 brand-icon.png "$root/usr/share/pixmaps/$name.png"
cat /usr/local/LICENSE "$app/LICENSE" /desktop/CC-Switch-LICENSE.txt > "$doc/copyright"
cat > "$root/DEBIAN/control" <<EOF
Package: $name
Version: $upstream~preview$preview-1
Section: utils
Priority: optional
Architecture: amd64
Maintainer: luocuiyu <luocuiyu@users.noreply.github.com>
Homepage: https://github.com/luocuiyu/PrivateServe
Installed-Size: $(du -sk "$root" | cut -f1)
Depends: libc6 (>= 2.35), libstdc++6 (>= 12), libgcc-s1, ca-certificates, libgtk-3-0, libwebkit2gtk-4.1-0, libayatana-appindicator3-1, libssl3, libnss3, libasound2, libgbm1, libxss1, libatk-bridge2.0-0, libdrm2, libxkbcommon0, libxdamage1, libxrandr2, libxfixes3, libxcomposite1, libnotify4, libcups2, libxtst6, xdg-utils, libx11-6, dbus-user-session | dbus-x11
Recommends: xwayland
Description: PrivateServe Linux desktop model gateway
 Graphical desktop application with an isolated local gateway and embedded CC Switch.
EOF
(cd "$root" && find usr -type f -exec md5sum {} + > DEBIAN/md5sums)
dpkg-deb --root-owner-group -Zxz -z3 --build "$root" "/out/PrivateServe-Desktop-$upstream-preview$preview-amd64.deb"
