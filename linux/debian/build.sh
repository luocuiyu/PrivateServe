#!/bin/sh
# Run inside the dedicated Docker build stage on the adapted Linux copy.
set -eu
test "$PWD" = /opt/privateserve
test "$(dpkg --print-architecture)" = amd64
name=privateserve-server
upstream=$(node -p "require('./package.json').version")
version="$upstream~preview2-1"
root=/tmp/package
app=$root/usr/lib/$name
doc=$root/usr/share/doc/$name
install -d "$app" "$doc" "$root/DEBIAN" /out
cp -R . "$app/"
rm "$app/linux/check.mjs" "$app/linux/prepare.mjs"
find "$app" -type f -exec chmod 0644 {} +
chmod 0755 "$app/bohr"
install -m 0755 /usr/local/bin/node "$app/node"
printf 'Bundled Node.js %s\n\n' "$(node -v)" > "$doc/copyright"
cat /usr/local/LICENSE >> "$doc/copyright"
install -Dm 0644 "/packaging/$name.service" "$root/lib/systemd/system/$name.service"
install -Dm 0644 /packaging/default "$root/etc/default/$name"
echo "/etc/default/$name" > "$root/DEBIAN/conffiles"
for script in postinst prerm postrm; do
    sh -n "/packaging/$script"
    install -m 0755 "/packaging/$script" "$root/DEBIAN/$script"
done
cat > "$root/DEBIAN/control" <<EOF
Package: $name
Version: $version
Section: net
Priority: optional
Architecture: amd64
Maintainer: luocuiyu <luocuiyu@users.noreply.github.com>
Homepage: https://github.com/luocuiyu/PrivateServe
Installed-Size: $(du -sk "$root" | cut -f1)
Depends: libc6 (>= 2.35), libstdc++6 (>= 12), libgcc-s1, ca-certificates, systemd (>= 249), init-system-helpers (>= 1.60)
Description: PrivateServe model gateway with a web console
 Single-admin gateway for OpenAI and Anthropic compatible clients.
 Includes a private Node.js runtime and a systemd unit.
EOF
(cd "$root" && find usr lib etc -type f -exec md5sum {} + > DEBIAN/md5sums)
dpkg-deb --root-owner-group -Zxz -z4 --build "$root" "/out/PrivateServe-Server-$upstream-preview2-amd64.deb"
