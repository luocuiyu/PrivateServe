#!/bin/sh
# Disposable Debian test container only. Start with systemd and ca-certificates installed.
set -eu
test -f /.dockerenv
test ! -e /run/systemd/system
test ! -e /var/lib/privateserve-server
test ! -e /etc/default/privateserve-server
test ! -e /usr/lib/privateserve-server
set -- /packages/*.deb
test "$#" = 1
deb=$1
name=privateserve-server
state=/var/lib/$name
cfg=/etc/default/$name
app=/usr/lib/$name
unit=$name.service
# Create a simulated previous revision so dpkg runs the real upgrade hooks.
dpkg-deb -R "$deb" /tmp/previous
sed -i 's/^Version:.*/Version: 0.0.1/' /tmp/previous/DEBIAN/control
dpkg-deb -Znone --build /tmp/previous /tmp/old.deb
dpkg -i /tmp/old.deb
systemctl is-enabled "$unit"
systemd-analyze verify "$unit"
# PID 1 in this container is sh. Emulate the private StateDirectory and dynamic UID.
install -d -o 61500 -g 61500 -m 0700 "$state"
run_server() {
    set -a
    . "$cfg"
    set +a
    cd "$app"
    setpriv --reuid=61500 --regid=61500 --clear-groups --no-new-privs ./node linux/serve.mjs >/tmp/ps.log 2>&1 &
    pid=$!
    trap 'cat /tmp/ps.log; kill "$pid" 2>/dev/null || true' EXIT
    ./node --input-type=module <<'JS'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const admin = 'http://127.0.0.1:' + process.env.ADMIN_PORT
const api = 'http://127.0.0.1:' + process.env.API_PORT
for (let i = 0; i < 60; i++) {
  if ((await fetch(api + '/healthz').catch(() => null))?.ok) break
  await delay(100)
}
assert.deepEqual(await (await fetch(api + '/healthz')).json(), { ok: true })
assert.equal((await fetch(admin + '/admin/keys')).status, 401)
assert.equal((await fetch(api + '/v1/models')).status, 401)
const password = fs.readFileSync('/var/lib/privateserve-server/secrets/admin-password', 'utf8').trim()
const result = await fetch(admin + '/login', {
  method: 'POST', body: new URLSearchParams({ password }), headers: { origin: admin }, redirect: 'manual'
})
assert.equal(result.status, 303)
const headers = { cookie: result.headers.get('set-cookie').split(';')[0], origin: admin }
const { groups } = await (await fetch(admin + '/admin/platforms/accounts', { headers })).json()
for (const source of ['bohrium-cn', 'krowork-cn', 'krowork-global']) {
  assert.ok(groups.find(g => g.source === source)?.method, source + ' missing')
}
assert.match(await (await fetch(admin + '/server-config.js', { headers })).text(), /"linuxEdition":"Server"/)
assert.equal((await fetch(admin + '/oauth/krowork/result')).status, 200)
assert.equal((await fetch(admin + '/oauth/krowork/cn/callback?state=invalid')).status, 400)
const keys = await (await fetch(admin + '/admin/keys', { headers })).json()
if (process.env.API_PORT === '8780') {
  assert.equal(keys.keys.length, 0)
  assert.equal((await fetch(admin + '/admin/keys', { method: 'POST', body: '{}', headers })).status, 201)
} else assert.equal(keys.keys.length, 1)
const log = fs.readFileSync('/tmp/ps.log','utf8')
const internal = log.match(/PrivateServe listening on (http:\/\/127\.0\.0\.1:\d+)/)[1]
assert.equal((await fetch(internal + '/admin/keys')).status, 403)
const free = log.match(/Free-LLM Router ready on (127\.0\.0\.1:\d+)/)[1]
assert.equal((await fetch('http://' + free + '/dashboard')).status, 403)
for (const port of [process.env.ADMIN_PORT, process.env.API_PORT]) {
  const hex = Number(port).toString(16).toUpperCase().padStart(4, '0')
  assert.ok(fs.readFileSync('/proc/net/tcp', 'utf8').includes('0100007F:' + hex))
}
console.log('Verified loopback, internal isolation, managed keys and sign-in on', admin)
JS
    kill "$pid"
    wait "$pid"
    trap - EXIT
    cd /
}
run_server
test "$(stat -c %a "$state/secrets/admin-password")" = 600
sha256sum "$state"/secrets/* > /tmp/before
sed -i 's/8780/19780/;s/8781/19781/' "$cfg"
apt-get install -y "$deb"
sha256sum -c /tmp/before
grep -q 'ADMIN_PORT=19781' "$cfg"
test -z "$(dpkg -V "$name" | grep -v /etc/default/ || true)"
run_server
dpkg -r "$name"
test -f "$cfg"
test ! -e "$app/node"
dpkg -P "$name"
test ! -e "$cfg"
test ! -L "/etc/systemd/system/multi-user.target.wants/$unit"
sha256sum -c /tmp/before
test -s "$state/data/.local-model-gateway/api-keys.json"
echo 'Debian lifecycle checks passed'
