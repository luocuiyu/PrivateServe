import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createQuwork, normalizeModels } from './quwork-adapter/index.mjs'
import { createVault } from './quwork-adapter/vault.mjs'
import cc from './cc-switch.cjs'

const model = 'quwork/example/chat'
const session = { llmToken: 'model-token', accessToken: 'account-token' }

test('QuWork keeps chat IDs and unknown prices, skips duplicates and non-chat models', () => {
  const list = normalizeModels([{ id: 'example/chat' }, { id: 'example/chat', ability_tags: ['vision', 'reasoning'] },
    { id: 'picture', ability_tags: ['image'] }, { id: 'text-embedding-3' }, { id: 'bad id' }])
  assert.equal(list.length, 1)
  assert.equal(list[0].id, model)
  assert.equal(list[0].images, true)
  assert.equal(list[0].reasoning, true)
  assert.equal(list[0].credit_multiplier, null)
  assert.equal(cc.provider('codex', model).apiFormat, 'openai_responses')
  assert.equal(cc.provider('claude', model).apiFormat, 'anthropic')
  assert.equal(cc.provider('opencode', model).apiFormat, 'openai_chat')
})

test('QuWork exposes separate verified expirations without counting permanent points', async () => {
  const soon = Date.now() + 3600000
  const later = soon + 90000000
  const client = createQuwork('', async url => url.endsWith('/models') ? catalog() : Response.json({
    data: { points_entitlement: {
      total_points: 123, permanent_points: 100, limited_points: 10, limited_points_expires_at: later,
      active_subscription: { remaining_points: 13, expires_at: soon }
    } }
  }), memoryVault())
  await client.connect(session)
  const balance = await client.credits()
  assert.equal(balance.expiresAt, soon)
  assert.deepEqual(balance.expiring, [{ type: 'subscription', amount: 13, at: soon }, { type: 'limited', amount: 10, at: later }])
})

test('QuWork isolates credit and inference tokens and retains the previous account on failure', async () => {
  let saved, fail = false
  const vault = { load: async () => null, save: async value => { saved = value }, clear: async () => { saved = null } }
  const client = createQuwork('', async (url, options) => {
    assert.equal(options.redirect, 'error')
    if (url.endsWith('/user/self')) {
      assert.equal(options.headers.Authorization, 'Bearer account-token')
      if (fail) return new Response('account-token', { status: 401 })
      return Response.json({ data: { points_entitlement: {
        total_points: '18.25', permanent_points: '10', limited_points: '0', active_subscription: { remaining_points: '8.25' }
      } } })
    }
    if (options.headers.Authorization !== 'Bearer model-token') return new Response('sensitive', { status: 403 })
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'example/chat' }] })
    return Response.json({ choices: [{ message: { content: 'OK' } }] })
  }, vault)
  await client.connect(session)
  assert.deepEqual(await client.credits(), { total: 18.25, permanent: 10, limited: 0, subscription: 8.25, expiresAt: null })
  await assert.rejects(client.connect({ llmToken: 'bad-token' }), { status: 403 })
  assert.equal(saved.accounts.length, 1)
  assert.equal(saved.accounts[0].llmToken, session.llmToken)
  assert.equal(saved.accounts[0].accessToken, session.accessToken)
  fail = true
  await assert.rejects(client.credits(), { status: 401 })
  assert.equal((await client.test(model)).reply, 'OK')
  assert.doesNotMatch(JSON.stringify(await client.status()), /account-token|model-token/)
  await client.remove()
  assert.deepEqual(await client.catalog(), [])
  await assert.rejects(client.test(model), { status: 401 })
})

test('Windows credential storage survives restart without writing a plain token', { skip: process.platform !== 'win32' }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'quwork-vault-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  await createVault(dir).save(session)
  const bytes = await fs.readFile(path.join(dir, 'quwork.dpapi'))
  assert.equal(bytes.includes(session.llmToken), false)
  assert.equal(bytes.includes(session.accessToken), false)
  assert.deepEqual(await createVault(dir).load(), session)
  await createVault(dir).clear()
  assert.equal(await createVault(dir).load(), null)
})

function memoryVault (data) {
  return {
    load: async () => structuredClone(data),
    save: async value => { data = structuredClone(value) },
    clear: async () => { data = null }
  }
}

const catalog = () => Response.json({ data: [{ id: 'example/chat' }] })

test('migration, deduplication, fixed IDs, rotation, failure cooldown and selection persist', async () => {
  const vault = memoryVault(session)
  const seen = []
  let reject = false
  const request = async (url, { headers }) => {
    if (url.endsWith('/models')) return catalog()
    seen.push(headers.Authorization)
    if (reject && headers.Authorization.endsWith('model-token')) return new Response(null, { status: 429 })
    return Response.json({ ok: true })
  }
  const client = createQuwork('', request, vault)
  const call = (id = model) => client.forward('/responses', { model: id })
  const first = (await client.status()).selectedId
  assert.equal(await client.connect(session), first)
  const second = await client.connect({ llmToken: 'second' })
  assert.equal((await client.status()).accounts.length, 2)
  assert.ok((await client.catalog()).some(item => item.id === 'quwork/' + second + '/example/chat'))
  await client.configure({ action: 'rotate', value: true })
  await call()
  await call()
  assert.deepEqual(seen, ['Bearer model-token', 'Bearer second'])
  reject = true
  await call()
  assert.equal((await client.status()).failovers, 1)
  await call()
  await call()
  assert.deepEqual(seen.slice(-4), ['Bearer model-token', 'Bearer second', 'Bearer second', 'Bearer second'])
  await assert.rejects(call('quwork/' + first + '/example/chat'), { status: 429 })
  await client.configure({ action: 'select', id: second })
  await client.configure({ action: 'rename', id: second, value: '备用' })
  await client.configure({ action: 'enabled', id: first, value: false })
  const restored = createQuwork('', request, vault)
  const status = await restored.status()
  assert.equal(status.selectedId, second)
  assert.equal(status.rotate, false)
  assert.equal(status.accounts[1].name, '备用')
  await assert.rejects(restored.forward('/responses', { model: 'quwork/' + first + '/example/chat' }), { status: 401 })
  await restored.remove(second)
  assert.deepEqual(await restored.catalog(), [])
})

test('account renewal is shared, stored and never replaces the model credential', async () => {
  const vault = memoryVault(session)
  let refreshes = 0
  const request = async (url, { headers }) => {
    if (url.endsWith('/refresh')) {
      refreshes++
      return Response.json({ data: { token: 'new-account', expire: Math.floor(Date.now()/1000)+7200 } })
    }
    if (url.endsWith('/self')) return headers.Authorization === 'Bearer new-account'
      ? Response.json({ data: { points_entitlement: { total_points: '23.5' } } })
      : new Response(null, { status: 401 })
    return catalog()
  }
  const client = createQuwork('', request, vault)
  await Promise.all([client.credits(), client.credits()])
  assert.equal((await createQuwork('', request, vault).credits()).total, 23.5)
  assert.equal(refreshes, 1)
  assert.equal((await vault.load()).accounts[0].llmToken, session.llmToken)
})

test('check-in is opt-in, skips ineligible accounts and never repeats an uncertain POST', async () => {
  for (const outcome of ['blocked', 'unknown', 'done']) {
    const vault = memoryVault(session)
    let posts = 0
    const request = async (url, options) => {
      if (url.endsWith('/models')) return catalog()
      if (url.endsWith('/status')) return Response.json({ data: { can_claim: true, wechat_required: outcome === 'blocked' } })
      if (url.endsWith('/claim') && options.method === 'POST') {
        posts++
        if (outcome === 'unknown') throw Error('offline')
        return Response.json({ data: { granted: true, points: 10 } })
      }
      throw Error('unexpected request')
    }
    const client = createQuwork('', request, vault)
    await client.connect({ llmToken: 'manual' })
    await client.maintain()
    assert.equal(posts, 0)
    await client.configure({ action: 'autoCheckin', value: true })
    await Promise.all([client.maintain(), client.checkin('all')])
    const restarted = createQuwork('', request, vault)
    await restarted.maintain()
    const results = await restarted.checkin('all')
    assert.equal(results.length, 1)
    assert.equal(results[0].state, outcome)
    assert.equal(posts, outcome === 'blocked' ? 0 : 1)
  }
})

test('QuWork reports a rejected status check without submitting a claim or exposing upstream HTML', async () => {
  const calls = []
  const client = createQuwork('', async url => {
    calls.push(url.split('/').pop())
    return new Response('<html>private-trace</html>', { status: 405 })
  }, memoryVault(session))
  const id = (await client.status()).selectedId
  await assert.rejects(client.checkin(id), { status: 405, message: /未提交领取.*HTTP 405/ })
  const [result] = await client.checkin('all')
  assert.equal(result.state, 'failed')
  assert.match(result.message, /HTTP 405/)
  assert.doesNotMatch(result.message, /private-trace/)
  assert.deepEqual(calls, ['status', 'status'])
  assert.equal((await client.status()).accounts[0].reward, null)
})

test('QuWork confirms an existing check-in after a temporary 405 without trying to claim again', async () => {
  let blocked = true
  const calls = []
  const client = createQuwork('', async (url, options) => {
    calls.push([url.split('/').pop(), options.method || 'GET'])
    if (url.endsWith('/refresh')) return new Response(null, { status: 405 })
    if (blocked) return new Response(null, { status: 401 })
    return Response.json({ data: { claimed: true, can_claim: false } })
  }, memoryVault(session))
  const id = (await client.status()).selectedId
  await assert.rejects(client.checkin(id), { status: 405, message: /HTTP 405/ })
  blocked = false
  assert.equal((await client.checkin(id)).message, '今日已签到')
  assert.equal((await client.status()).accounts[0].message, null)
  assert.deepEqual(calls, [['status', 'GET'], ['refresh', 'GET'], ['status', 'GET']])
})

test('QuWork keeps check-in results per account and only verifies a rejected claim on retry', async () => {
  const vault = memoryVault(session)
  let posts = 0
  const request = async (url, opts) => {
    if (url.endsWith('/models')) return catalog()
    if (url.endsWith('/status')) return Response.json({ data: { can_claim: true } })
    if (url.endsWith('/claim')) {
      posts++
      if (opts.headers.Authorization === 'Bearer account-token') return new Response(null, { status: 405 })
      return Response.json({ data: { granted: true, points: 3 } })
    }
    throw Error('Unexpected request')
  }
  const client = createQuwork('', request, vault)
  await client.connect({ llmToken: 'second', accessToken: 'another-token' })
  const [first, second] = await client.checkin('all')
  assert.equal(first.state, 'unknown')
  assert.match(first.message, /待确认.*HTTP 405/)
  assert.equal(second.state, 'done')
  assert.match(second.message, /\+3 积分/)
  const restarted = createQuwork('', request, vault)
  assert.equal((await restarted.checkin(first.id)).state, 'unknown')
  assert.equal(posts, 2)
})

test('QuWork ranks by balance or the earliest verified expiry, then falls back to rotation', async () => {
  const used = []
  let queries = 0
  const request = async (url, opts) => {
    if (url.endsWith('/models')) return catalog()
    const key = opts.headers.Authorization.slice(7)
    if (url.endsWith('/self')) {
      queries++
      const total = { a: 10, b: 70, c: 100 }[key]
      const sub = key === 'c' ? null : { remaining_points: 5, expires_at: Math.trunc(Date.now()/1000) + total * 100 }
      return Response.json({ data: { points_entitlement: { total_points: total, active_subscription: sub } } })
    }
    used.push(key)
    return Response.json({})
  }
  const client = createQuwork('', request, memoryVault())
  for (const id of ['a','b','c']) await client.connect({ llmToken: id, accessToken: id })
  await client.configure({ action: 'rotate', value: true })
  for (const strategy of ['balance', 'expiry']) {
    await client.configure({ action: 'strategy', value: strategy })
    await client.forward('/responses', { model })
  }
  assert.deepEqual(used, ['c', 'a'])
  assert.equal(queries, 3)
  await assert.rejects(client.configure({ action: 'strategy', value: 'invalid' }))
})

// Inject the mock only in the test process. Production endpoints stay fixed.
function mockUpstream () {
  const local = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://127.0.0.1:')) return local(url, options)
    if (!String(url).startsWith('https://llm.quwork.cn/v1/')) throw Error('offline')
    if (options.headers.Authorization !== 'Bearer model-token') return new Response('bad token', { status: 401 })
    if (url.endsWith('/messages') && options.headers['x-api-key'] !== 'model-token') return new Response('bad key', { status: 401 })
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'example/chat' }] })
    const body = JSON.parse(options.body)
    if (body.reject) return new Response('model-token', { status: 429 })
    if (body.stream) {
      return new Response('data: first\n\ndata: second\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }
    return Response.json({ path: new URL(url).pathname, body, version: options.headers['anthropic-version'],
      choices: [{ message: { content: 'OK' } }] })
  }
}

test('gateway routes native QuWork requests, streaming, tests and model pools', { timeout: 45000 }, async t => {
  const probe = http.createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'quwork-test-'))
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
  assert.equal((await call('/v1/responses', { model })).status, 401)
  const connected = await call('/admin/quwork/account', { llmToken: session.llmToken })
  assert.equal(connected.status, 200)
  assert.doesNotMatch(await connected.text(), /model-token/)
  assert.equal((await call('/admin/quwork/credits')).status, 400)
  const saved = once(child, 'message')
  child.send({ type: 'quwork-login', id: 'login', session })
  assert.deepEqual((await saved)[0], { id: 'login', error: null })
  assert.equal((await (await call('/admin/quwork/status')).json()).creditsAvailable, true)
  assert.equal((await (await call('/admin/upstreams/test', { model })).json()).reply, 'OK')
  key = (await (await call('/admin/keys', { name: 'test' })).json()).key.secret
  assert.ok((await (await call('/v1/models')).json()).data.some(item => item.id === model))
  for (const route of ['/v1/messages', '/v1/responses', '/v1/chat/completions']) {
    const input = { model, tools: [{ name: 'example' }], stream: false }
    const data = await (await call(route, input)).json()
    assert.equal(data.path, route)
    assert.deepEqual(data.body, { ...input, model: 'example/chat' })
    if (route === '/v1/messages') assert.equal(data.version, '2023-06-01')
    const stream = await call(route, { ...input, stream: true })
    assert.equal(stream.headers.get('content-type'), 'text/event-stream')
    assert.equal(await stream.text(), 'data: first\n\ndata: second\n\n')
  }
  const failed = await call('/v1/responses', { model, reject: true })
  assert.equal(failed.status, 429)
  assert.doesNotMatch(await failed.text(), /model-token/)
  assert.equal((await call('/admin/source-pool', { models: [model], strategy: 'priority' })).status, 200)
  for (const route of ['/v1/chat/completions', '/v1/messages', '/v1/responses']) {
    const result = await call(route, { model: 'pool/auto' })
    assert.equal(result.headers.get('x-local-model-gateway-upstream'), model)
    assert.equal((await result.json()).path, route)
  }
  const { rows } = await (await call('/admin/usage')).json()
  assert.equal(rows.length, 10)
  assert.equal(rows.filter(row => row.pool === 'pool/auto').length, 3)
  assert.ok(rows.every(row => row.model === model && row.account.startsWith('acc-')))
  assert.equal(rows.filter(row => !row.ok).length, 1)
  assert.doesNotMatch(JSON.stringify(rows), /model-token|account-token|tools|choices/)
  assert.equal((await call('/admin/quwork/account', undefined, 'DELETE')).status, 200)
  assert.equal((await call('/v1/messages', { model })).status, 401)
})
