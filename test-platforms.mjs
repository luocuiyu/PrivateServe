import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createPlatforms } from './platforms/index.mjs'
import { platforms } from './platforms/adapters.mjs'

function mockUpstream () {
  const original = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    const { hostname, pathname, port } = new URL(url)
    if (hostname === '127.0.0.1' && port !== '8790') return original(url, options)
    if (pathname === '/v2/plugin/auth/state') return Response.json({data: {state: 'test-state', authUrl: 'https://workbuddy.cn/mock'}})
    if (hostname === 'www.workbuddy.cn' && pathname.startsWith('/v2/billing/meter/')) {
      if (options.headers.Authorization !== 'Bearer test-backup') return new Response('', { status: 403 })
      if (pathname.endsWith('/checkin-activity-status')) return Response.json({ code: 0, data: { active: true, today_checked_in: false } })
      if (pathname.endsWith('/daily-checkin')) return Response.json({ code: 0, data: { credit: 75 } })
    }
    if (hostname === 'account.minimax.io') {
      if (pathname.endsWith('/device/code')) return Response.json({ verification_uri: 'https://account.minimax.io/verify',
        user_code: 'TEST', device_code: 'private-device', expires_in: 300, interval: 1 })
      if (pathname.endsWith('/token')) return Response.json({ access_token: 'private-access', refresh_token: 'private-refresh',
        token_type: 'Bearer', expires_in: 3600 })
    }
    const body = options.body && JSON.parse(options.body)
    if (body?.model === 'MiniMax-M2.7' && options.headers?.Authorization === 'Bearer private-access') {
      return new Response('private-billing-response', { status: 402 })
    }
    if (options.headers?.Authorization === 'Bearer invalid' || body?.reject) return new Response('secret-value', { status: 401 })
    if (hostname === '127.0.0.1' && port === '8790') {
      if (pathname === '/v1/balance') return Response.json({ remaining: 0 })
      if (pathname === '/v1/models') return Response.json({ data: [{ id: 'hub', protocols: ['responses'] }] })
    }
    if (pathname === '/openapi/model-gateway/v1/models') return Response.json({ data: [{ id: 'lab/a' }, { id: 'embedding' }] })
    if (pathname.endsWith('/quota/info')) return Response.json({ data: { quotaAvailable: 33, quotaTotal: 40 } })
    if (pathname === '/config/model-map') return Response.json({ models: {
      a: { provider_type: 'openai' }, b: { provider_type: 'anthropic' },
      c: { provider_type: 'dashscope', proxy_path: '/compatible/v1' },
      d: { provider_type: 'dashscope', proxy_path: '//example.com' }
    } })
    if (pathname.endsWith('/credit/balance')) return Response.json({ totalCredits: 12 })
    if (pathname === '/api/v1/model-manager/models') return Response.json({ data: { models: [{ slug: 'astro' }, { slug: 'hidden', hidden: true }] } })
    if (pathname.endsWith('/user/profile')) return Response.json({ data: { id: 1, user_id: 'one' } })
    if (pathname.endsWith('/credit/details')) return Response.json({ details: [{ remaining_amount: 5, granted_amount: 10 }] })
    if (pathname.endsWith('/model_catalog')) return Response.json({ categories: [{ type: 'chat', models: [{ name: 'panda' }] }] })
    if (pathname.endsWith('/points/v1/balance')) return Response.json({ available_points: 0 })
    if (pathname === '/v1/model/builtin') return Response.json({ builtinModels: [{ model_id: 'h' }] })
    if (pathname.endsWith('/statistics/plugin')) return Response.json({ metrics: [{ name: 'usageTotalPackageCredit', package_credit_remain: 11 }] })
    if (!body || !/\/(messages|responses|chat\/completions)$/.test(pathname)) throw Error('unexpected URL')
    if (body.stream && pathname.endsWith('/chat/completions')) {
      const event = { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }
      return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (body.stream) return new Response('data: sample\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    return Response.json({ pathname, body, version: options.headers['anthropic-version'],
      choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }], output_text: 'OK', usage: {} })
  }
}

const config = { key: 'secret-value', secret: 'sk-example', action: 'connect', userId: 'user', deviceId: 'device', quotaToken: 'quota-secret' }

test('six catalogs, quota, routing, persistence and safe replacement', async t => {
  const savedFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = savedFetch })
  mockUpstream()
  let records, last
  const vault = { persistent: true, load: async () => records, save: async data => { records = data }, clear: async () => { records = null } }
  const mock = (url, options) => { last = { url, ...options }; return fetch(url, options) }
  const registry = createPlatforms('', mock, vault)
  await Promise.all(Object.keys(platforms).map(id => registry.manage({ ...config, id })))
  assert.equal(records.length, 6)
  assert.doesNotMatch(JSON.stringify(await registry.status()), /secret-value|sk-example|quota-secret/)
  const reloaded = createPlatforms('', mock, vault)
  const rows = await reloaded.catalog()
  assert.equal(rows.length, 11)
  assert.deepEqual(rows.find(m => m.id === 'raccoon/panda').protocols, ['chat', 'messages'])
  assert.deepEqual(rows.find(m => m.id === 'bohrium/lab/a').native, ['chat', 'responses', 'messages'])
  for (const [id, remaining] of Object.entries({ bohrium: 33, krowork: 12, minimax: 5, raccoon: 0, codearts: 11 })) {
    const balance = await reloaded.balance(id)
    assert.equal(balance.remaining, remaining)
    assert.equal(balance.unit, { bohrium: '额度', krowork: '积分', minimax: '额度', raccoon: '积分', codearts: '额度' }[id])
    if (id === 'bohrium') assert.equal(last.headers.Authorization, 'Bearer quota-secret')
  }
  await assert.rejects(reloaded.balance('astudio'), { status: 400 })
  for (const [id, protocol, pathname] of [
    ['krowork/a', 'responses', '/openai/v1/responses'], ['krowork/b', 'messages', '/anthropic/v1/messages'],
    ['krowork/c', 'chat', '/compatible/v1/chat/completions'], ['codearts/h', 'chat', '/api/v2/chat/completions'],
    ['minimax/MiniMax-M2.7', 'messages', '/mavis/api/v1/llm/v1/messages']
  ]) {
    const target = await reloaded.resolve(id)
    const response = await target.send(protocol, {}, AbortSignal.timeout(3000))
    assert.equal((await response.json()).pathname, pathname)
    assert.equal(last.redirect, 'error')
    if (id.startsWith('codearts/')) assert.match(last.headers.Authorization, /^SDK-HMAC-SHA256 .*Signature=[0-9a-f]{64}$/)
    else if (id.startsWith('krowork/')) assert.equal(last.headers['x-model'], target.raw)
  }
  await assert.rejects(reloaded.manage({ ...config, id: 'astudio', key: 'invalid' }), { status: 401 })
  assert.equal((await reloaded.test('astudio/astro')).reply, 'OK')
  await reloaded.manage({ id: 'astudio', action: 'enabled', enabled: false })
  await assert.rejects(reloaded.resolve('astudio/astro'), { status: 400 })
  await reloaded.manage({ ...config, id: 'astudio', mode: 'hub' })
  assert.equal((await reloaded.balance('astudio')).remaining, 0)
  assert.equal((await reloaded.balance('astudio')).unit, '额度')
  assert.deepEqual((await reloaded.resolve('astudio/hub')).native, ['responses'])
  await reloaded.manage({ id: 'astudio', action: 'remove' })
  assert.equal(records.length, 5)
})

test('empty or malformed authorizations never overwrite saved settings', async () => {
  const vault = { load: async () => [], save: async () => assert.fail('unexpected save') }
  const registry = createPlatforms('', async () => Response.json({}), vault)
  await assert.rejects(registry.manage({ ...config, id: 'minimax' }), { status: 401 })
  await assert.rejects(registry.manage({ ...config, id: 'krowork', deviceId: '' }), { status: 400 })
  await assert.rejects(registry.manage({ ...config, id: 'bohrium' }), { status: 502 })
  await assert.rejects(registry.manage({ ...config, id: 'codearts', secret: 'x\ny' }), { status: 400 })
})

test('gateway forwards SSE, converts Messages, routes mixed pools and masks failures', { timeout: 45000 }, async t => {
  const probe = http.createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'platforms-test-'))
  const mock = 'data:text/javascript;base64,' + Buffer.from('(' + mockUpstream + ')()').toString('base64')
  const child = fork(new URL('./server.mjs', import.meta.url), [], {
    env: { ...process.env, HOME: home, USERPROFILE: home, LOCAL_MODEL_GATEWAY_PORT: String(port) },
    execArgv: ['--import', mock], silent: true, windowsHide: true
  })
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }
    await fs.rm(home, { recursive: true, force: true, maxRetries: 5 })
  })
  let key
  const call = (route, body, method = body ? 'POST' : 'GET') => fetch('http://127.0.0.1:' + port + route, {
    method, headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01',
      ...(key ? { Authorization: 'Bearer ' + key } : {}) }, body: JSON.stringify(body)
  })
  for (let i = 0; i < 100; i++) {
    if (await call('/healthz').then(r => r.ok, () => false)) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const model = 'astudio/astro'
  for (const file of ['workspace.js', 'workspace-data.js', 'feedback.js']) {
    const script = await call('/' + file)
    assert.equal(script.status, 200)
    assert.match(script.headers.get('content-type'), /javascript/)
    assert.match(await script.text(), file === 'feedback.js' ? /feedbackUI/ : /ConsoleData/)
  }
  assert.deepEqual(await (await call('/admin/usage/live')).json(), { active: [], cooldowns: [], last: null })
  const loginSession = await (await call('/admin/workbuddy/login', { region: 'cn' })).json()
  assert.ok(loginSession.id)
  const loginPath = '/admin/workbuddy/login/' + loginSession.id
  assert.equal((await (await call(loginPath, null, 'DELETE')).json()).cancelled, true)
  assert.equal((await (await call(loginPath, null, 'DELETE')).json()).cancelled, false)
  assert.equal((await call(loginPath)).ok, false)
  assert.equal((await call('/v1/responses', { model })).status, 401)
  for (const id of ['astudio', 'raccoon', 'minimax']) {
    const response = await call('/admin/platforms', { id, ...config })
    assert.equal(response.status, 200)
    assert.doesNotMatch(await response.text(), /secret-value/)
  }
  assert.equal((await (await call('/admin/upstreams/test', { model })).json()).protocol, 'responses')
  key = (await (await call('/admin/keys', { name: 'test' })).json()).key.secret
  const accounts = '/admin/platforms/accounts'
  const kro = { source: 'krowork-cn', method: 'browser', clientId: 'app-cn', action: 'begin' }
  const global = await (await call(accounts, { ...kro, source: 'krowork-global', clientId: 'app-global' })).json()
  const foreignLogin = new URL(global.url)
  assert.equal(foreignLogin.hostname, 'auth.kro.work')
  const international = new URL(foreignLogin.searchParams.get('redirect_uri'))
  assert.equal(international.pathname, '/oauth/krowork/global/callback')
  international.searchParams.set('state', foreignLogin.searchParams.get('state'))
  international.searchParams.set('error', 'access_denied')
  const wrongRegion = new URL(international)
  wrongRegion.pathname = '/oauth/krowork/cn/callback'
  assert.equal((await fetch(wrongRegion)).status, 400)
  assert.equal((await fetch(international, { redirect: 'manual' })).status, 303)
  assert.equal((await call(accounts, { source: 'krowork-global', action: 'poll', session: global.session })).status, 401)
  const auth = await (await call(accounts, kro)).json()
  const login = new URL(auth.url)
  assert.equal(login.hostname, 'auth.krowork.com')
  const callback = new URL(login.searchParams.get('redirect_uri'))
  assert.equal(callback.href, 'http://127.0.0.1:' + port + '/oauth/krowork/cn/callback')
  callback.searchParams.set('state', login.searchParams.get('state'))
  callback.searchParams.set('error', 'access_denied')
  assert.equal((await fetch(callback, { method: 'POST' })).status, 403)
  const denied = await fetch(callback, { redirect: 'manual' })
  assert.equal(denied.status, 303)
  assert.equal(denied.headers.get('location'), '/oauth/krowork/result')
  assert.equal(denied.headers.get('referrer-policy'), 'no-referrer')
  assert.equal((await fetch(callback)).status, 400)
  assert.equal((await call(accounts, { source: kro.source, action: 'poll', session: auth.session })).status, 401)
  const source = 'minimax-global'
  const started = await (await call(accounts, { action: 'begin', source })).json()
  assert.equal(started.code, 'TEST')
  assert.doesNotMatch(JSON.stringify(started), /private-device/)
  await new Promise(resolve => setTimeout(resolve, started.interval + 50))
  const connected = await (await call(accounts, { action: 'poll', source, session: started.session })).json()
  assert.doesNotMatch(JSON.stringify(connected), /private-access|private-refresh/)
  const account = connected.groups.find(g => g.source === source).accounts[0]
  assert.equal(account.balance.remaining, 5)
  const billing = await (await call('/admin/upstreams/test', { model: source + '/MiniMax-M2.7' })).json()
  assert.equal(billing.ok, false)
  assert.equal(billing.status, 402)
  assert.match(billing.message, /HTTP 402.*积分不足或计费权限受限/)
  assert.match(billing.balanceHint, /剩余 5 额度/)
  assert.doesNotMatch(JSON.stringify(billing), /private-billing-response|private-access|额度已耗尽/)
  const status = async () => (await (await call(accounts)).json()).groups.find(g => g.source === source).accounts[0]
  assert.match((await status()).lastError, /计费权限/)
  const direct = source + '/MiniMax-M3'
  const streamed = await call('/v1/messages', { model: direct, stream: true })
  assert.match(await streamed.text(), /data: sample/)
  assert.equal((await status()).lastError, null)
  assert.ok((await (await call('/admin/usage')).json()).rows.some(row => row.account === account.uid && row.model === direct))
  assert.ok((await (await call('/v1/models')).json()).data.some(row => row.id === model))
  assert.equal((await call('/v1/messages', { model })).status, 400)
  const stream = await call('/v1/responses', { model, stream: true })
  assert.match(stream.headers.get('content-type'), /event-stream/)
  assert.match(await stream.text(), /data: sample/)
  const failed = await call('/v1/responses', { model, reject: true })
  assert.equal(failed.status, 401)
  assert.doesNotMatch(await failed.text(), /secret-value/)
  const messages = [{ role: 'user', content: 'Hi' }]
  const converted = await (await call('/v1/messages', { model: 'raccoon/panda', messages })).json()
  assert.equal(converted.content[0].text, 'OK')
  const models = [model, 'minimax/MiniMax-M2.7', 'raccoon/panda']
  assert.equal((await call('/admin/source-pool', { models, strategy: 'priority' })).status, 200)
  for (const [i, route] of ['/v1/responses', '/v1/messages', '/v1/chat/completions'].entries()) {
    const response = await call(route, { model: 'pool/auto', messages, tools: [{ name: 'tool' }] })
    assert.equal(response.headers.get('x-local-model-gateway-upstream'), models[i])
    const data = await response.json()
    assert.equal(data.body.model, models[i].split('/')[1])
    assert.equal(data.body.tools[0].name, 'tool')
    if (i === 1) assert.equal(data.version, '2023-06-01')
  }
  for (const uid of ['primary', 'backup', 'global']) {
    const result = await call('/admin/workbuddy/import', { region: uid === 'global' ? 'global' : 'cn',
      credential: { auth: { accessToken: 'test-' + uid, refreshToken: 'dummy' }, account: { uid, nickname: uid } } })
    assert.equal(result.status, 200)
  }
  const { regions } = await (await call('/admin/workbuddy/accounts')).json()
  const target = regions.cn.accounts.find(a => a.name === 'backup').id
  const daily = '/admin/workbuddy/checkin'
  assert.equal((await call(daily, {})).status, 400)
  assert.equal((await call(daily, { accountId: regions.global.accounts[0].id })).status, 404)
  const blocked = await fetch('http://127.0.0.1:' + port + daily, { method: 'POST', body: JSON.stringify({ accountId: target }) })
  assert.equal(blocked.status, 403)
  assert.deepEqual(await (await call(daily, { accountId: target })).json(), { uid: target, state: 'done', message: '已领取 75 积分' })
})
