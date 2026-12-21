// Run only inside a disposable Linux container with empty writable tmpfs mounts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import http from 'node:http'
import fs from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import { selectRelease } from './releases.mjs'

test('Linux updates require a matching edition, verified URL and digest', () => {
  const asset = name => ({
    name, state: 'uploaded', digest: 'sha256:' + 'f'.repeat(64),
    browser_download_url: 'https://github.com/luocuiyu/PrivateServe/releases/download/test/' + name
  })
  const desktop = asset('PrivateServe-Desktop-99.1.0-preview3-amd64.deb')
  const server = asset('PrivateServe-Server-99.1.0-preview4-amd64.deb')
  const releases = [{ tag_name: 'test', assets: [desktop, server, asset('PrivateServe.exe')] }]
  assert.equal(selectRelease('Desktop', releases).update.name, desktop.name)
  assert.equal(selectRelease('Server', releases).update.name, server.name)
  assert.equal(selectRelease('Docker', releases).update, null)
  desktop.browser_download_url = 'https://example.org/' + desktop.name
  server.digest = ''
  assert.equal(selectRelease('Desktop', releases).update, null)
  assert.equal(selectRelease('Server', releases).update, null)
})

const admin = 'http://127.0.0.1:8781'
const api = 'http://127.0.0.1:8780'
const dir = '/data/.local-model-gateway/'
async function start (t) {
  const child = spawn(process.execPath, ['linux/serve.mjs'], { stdio: ['ignore', 'ignore', 'inherit'] })
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode) return
    const done = once(child, 'exit')
    child.kill('SIGKILL')
    await done
  }
  t.after(stop)
  for (let i = 0; i < 100; i++) {
    const res = await fetch(api + '/healthz').catch(() => null)
    if (res?.ok) {
      assert.deepEqual(await res.json(), { ok: true })
      return stop
    }
    await delay(80)
  }
  assert.fail('Gateway startup failed')
}
const signIn = (password, origin = admin) => fetch(admin + '/login', {
  method: 'POST', redirect: 'manual', body: new URLSearchParams({ password }), headers: { origin }
})
function consoleRequest (path, cookie, body, origin = admin) {
  return fetch(admin + path, {
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    headers: { cookie, origin, 'content-type': 'application/json' }
  })
}

test('Linux gateway with isolated volumes and simulated upstream', { timeout: 30000 }, async t => {
  assert.equal(process.platform, 'linux')
  assert.equal(process.cwd(), '/opt/privateserve')
  for (const path of ['/data', '/secrets']) assert.deepEqual(fs.readdirSync(path), [])
  const stop = await start(t)
  const password = fs.readFileSync('/secrets/admin-password', 'utf8').trim()
  const loggedIn = await signIn(password)
  assert.equal(loggedIn.status, 303)
  const cookie = loggedIn.headers.get('set-cookie').split(';')[0]
  let secret
  await t.test('management isolation, origin check, API authentication and logout', async () => {
    assert.equal((await fetch(api + '/admin/keys', { headers: { cookie } })).status, 404)
    assert.equal((await fetch(api + '/v1/models')).status, 401)
    assert.equal((await fetch(api + '/v1/responses', { method: 'POST' })).status, 401)
    assert.equal((await fetch(admin + '/admin/keys')).status, 401)
    assert.equal((await signIn('invalid')).status, 401)
    assert.equal((await signIn(password, 'https://example.org')).status, 403)
    assert.equal((await consoleRequest('/admin/keys', cookie, {}, 'https://example.org')).status, 403)
    assert.equal((await fetch(admin + '/linux.js')).status, 401)
    assert.equal((await fetch(admin + '/admin/linux-router-keys')).status, 401)
    const providers = await (await consoleRequest('/admin/linux-router-keys', cookie)).json()
    assert.ok(providers.length && providers.every(p => p.id && Array.isArray(p.keys)))
    assert.equal((await consoleRequest('/admin/linux-router-keys', cookie, { provider: 'invalid' })).status, 400)
    assert.match(await (await consoleRequest('/linux.js', cookie)).text(), /ccswitch:\/\/v1\/import/)
    assert.match(await (await consoleRequest('/server-config.js', cookie)).text(), /"linuxEdition":"Docker"/)
    assert.equal((await fetch(admin + '/oauth/krowork/result')).status, 200)
    assert.equal((await fetch(admin + '/oauth/krowork/cn/callback?state=invalid')).status, 400)
    assert.equal((await fetch(api + '/oauth/krowork/result')).status, 404)
    const other = (await signIn(password)).headers.get('set-cookie').split(';')[0]
    await consoleRequest('/logout', other, {})
    assert.equal((await consoleRequest('/admin/keys', other)).status, 401)
    const created = await consoleRequest('/admin/keys', cookie, { name: 'test' })
    assert.equal(created.status, 201)
    secret = (await created.json()).key.secret
    assert.ok(secret && !fs.readFileSync(dir + 'api-keys.json', 'utf8').includes(secret))
  })

  const calls = []
  const upstream = http.createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    if (req.headers.authorization !== 'Bearer fake-upstream-key') return res.writeHead(401).end()
    const { model } = JSON.parse(raw)
    calls.push(model)
    if (model === 'one') return res.writeHead(429, { 'Content-Type': 'application/json' }).end('{}')
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n')
    await delay(30)
    res.end('data: [DONE]\n\n')
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  t.after(() => upstream.close())
  const chat = model => fetch(api + '/v1/chat/completions', {
    method: 'POST', headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
    body: JSON.stringify({ model, stream: true, messages: [{ role: 'user', content: 'hi' }] })
  })
  await t.test('external source, model pool, 429 failover and streaming', async () => {
    const source = { id: 'mock', name: 'Mock', apiKey: 'fake-upstream-key',
      baseUrl: 'http://127.0.0.1:' + upstream.address().port + '/v1', models: ['one', 'two'] }
    assert.equal((await consoleRequest('/admin/external-upstreams', cookie, source)).status, 200)
    assert.ok(!fs.readFileSync(dir + 'external-upstreams.json', 'utf8').includes(source.apiKey))
    const group = { id: 'group-1', name: 'demo', models: ['ext/mock/one', 'ext/mock/two'],
      failover: { strategy: 'priority', conditions: ['rate'], maxSwitches: 1, timeoutSeconds: 5 } }
    assert.equal((await consoleRequest('/admin/source-pool', cookie,
      { models: [], groups: [group], strategy: 'priority' })).status, 200)
    const catalog = await fetch(api + '/v1/models', { headers: { 'x-api-key': secret } })
    assert.equal(catalog.status, 200)
    assert.ok((await catalog.json()).data.some(m => m.id === 'pool/group-1'))
    const answer = await chat('pool/group-1')
    assert.equal(answer.status, 200)
    assert.deepEqual(calls, ['one', 'two'])
    assert.equal(answer.headers.get('x-privateserve-pool-attempts'), '2')
    assert.match(answer.headers.get('content-type'), /event-stream/)
    assert.match(await answer.text(), /hello.*\[DONE\]/s)
  })
  await t.test('Anthropic messages and token count', async () => {
    const request = {
      method: 'POST', headers: { 'x-api-key': secret, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'ext/mock/two', stream: false, max_tokens: 20, messages: [{ role: 'user', content: 'hi' }] })
    }
    const tokens = await fetch(api + '/v1/messages/count_tokens', request)
    assert.ok((await tokens.json()).input_tokens > 0)
    const message = await fetch(api + '/v1/messages', request)
    assert.equal(message.status, 200)
    assert.equal((await message.json()).content[0].text, 'hello')
  })
  await t.test('encrypted account storage and process restart', async () => {
    const auth = { accessToken: 'fake-access', refreshToken: 'fake-refresh' }
    assert.equal((await consoleRequest('/admin/workbuddy/import', cookie, { region: 'cn', credential: { auth } })).status, 200)
    const wb = dir + 'workbuddy-vault/cn/'
    assert.ok(!fs.readFileSync(wb + fs.readdirSync(wb)[0], 'utf8').includes(auth.accessToken))
    const { createVault } = await import('./storage.mjs')
    const vault = createVault('/data/test-vault')
    await vault.save(auth)
    assert.deepEqual(await createVault('/data/test-vault').load(), auth)
    assert.ok(!fs.readFileSync('/data/test-vault/accounts.enc', 'utf8').includes(auth.refreshToken))
    await stop()
    const stopAgain = await start(t)
    assert.equal((await consoleRequest('/admin/keys', cookie)).status, 401)
    const fresh = (await signIn(password)).headers.get('set-cookie').split(';')[0]
    assert.equal((await (await consoleRequest('/healthz', fresh)).json()).regions.cn, 1)
    const response = await chat('pool/group-1')
    assert.equal(response.status, 200)
    assert.match(await response.text(), /hello/)
    await stopAgain()
    fs.renameSync('/secrets/vault.key', '/secrets/old-key')
    const failed = spawnSync(process.execPath, ['linux/serve.mjs'], { timeout: 3000 })
    assert.match(failed.stderr.toString(), /Missing .*vault.key/)
  })
})
