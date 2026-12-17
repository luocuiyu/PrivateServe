import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createPlatforms } from './platforms/index.mjs'
import { createAccountPools } from './platforms/account-pool.mjs'
import { deviceLogin } from './platforms/device-login.mjs'

const vault = () => ({
  async load () { return this.saved },
  async save (state) { this.saved = structuredClone(state) },
  async clear () { this.saved = null }
})
const source = 'minimax-cn'
const token = { access_token: 'access-test', refresh_token: 'refresh-test', token_type: 'Bearer', expires_in: 3600 }
function code (host) {
  return { verification_uri: 'https://' + host + '/verify', user_code: 'TEST', device_code: 'device-test', interval: 3, expires_in: 600 }
}

test('device PKCE, isolation, account selection, rotation, retry and usage attribution', async () => {
  let now = Date.now(), user = 'one', challenge, error, renewed = 0, reset = false
  const request = async (url, { headers, body, redirect }) => {
    assert.equal(redirect, 'error')
    if (url.endsWith('/device/code')) {
      challenge = body.get('code_challenge')
      return Response.json(code('account.minimax.cn'))
    }
    if (url.endsWith('/oauth2/token')) {
      if (body.has('refresh_token')) {
        renewed++
        return Response.json({ ...token, access_token: 'one-new' })
      }
      assert.equal(body.get('device_code'), 'device-test')
      assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), challenge)
      return Response.json({ ...token, access_token: user })
    }
    const first = headers.Authorization.startsWith('Bearer one')
    if (url.endsWith('/profile')) return Response.json({ data: { user_id: first ? 1 : 2, user_name: first ? 'A' : 'B' } })
    if (url.endsWith('/credit/details')) return Response.json({ details: [{ remaining_amount: first ? 0 : 55, granted_amount: 100 }] })
    if (url.endsWith('/messages')) {
      assert.equal(JSON.parse(body).model, 'MiniMax-M3')
      if (reset && headers.Authorization === 'Bearer one') return new Response('', { status: 401 })
      if (error && first) return new Response('sensitive', { status: error })
      return Response.json({ name: first ? 'A' : 'B' })
    }
    throw Error('unexpected route')
  }
  const storage = vault()
  const login = deviceLogin(request, {}, () => now)
  const pools = createAccountPools('', request, storage, login)
  const registry = createPlatforms('', request, vault(), pools)
  const manage = (action, extra) => pools.manage({ source, action, ...extra })
  async function add () {
    const start = await manage('begin')
    assert.doesNotMatch(JSON.stringify(start), /device-test|verifier/)
    const { session } = start
    assert.equal((await manage('poll', { session })).pending, true)
    now += 3000
    const result = await manage('poll', { session })
    assert.doesNotMatch(JSON.stringify(result), /refresh-test|access-test|device-test|Bearer/)
    await assert.rejects(manage('poll', { session }), { status: 410 })
    return result.groups.find(g => g.source === source).accounts
  }
  const cancelled = await manage('begin')
  await manage('cancel', cancelled)
  await assert.rejects(manage('poll', cancelled), { status: 410 })
  const [one] = await add()
  assert.equal(one.balance.remaining, 0)
  await manage('rename', { uid: one.uid, name: '工作' })
  assert.equal((await add())[0].name, '工作')
  user = 'two'
  const [, two] = await add()
  assert.equal(two.balance.remaining, 55)
  const model = source + '/MiniMax-M3'
  assert.ok((await registry.catalog()).some(m => m.id === model && m.native.includes('messages')))
  assert.equal(registry.supports(model, 'responses'), false)
  const attempts = []
  const target = await registry.resolve(model, uid => attempts.push(uid))
  const send = async () => (await target.send('messages', {}, AbortSignal.timeout(1000))).json()
  await manage('select', { uid: two.uid })
  assert.equal((await send()).name, 'B')
  assert.deepEqual(attempts, [two.uid])
  await manage('select', { uid: one.uid })
  error = 503
  await assert.rejects(send(), { status: 503 })
  await manage('rotate')
  assert.equal((await send()).name, 'B')
  assert.deepEqual(attempts.slice(-2), [one.uid, two.uid])
  error = 429
  assert.equal((await send()).name, 'B')
  await assert.rejects(send(), { status: 429 })
  error = null
  reset = true
  await manage('select', { uid: one.uid })
  await Promise.all([send(), send()])
  assert.equal(renewed, 1)
  await manage('enabled', { uid: one.uid, enabled: false })
  const restored = createAccountPools('', request, storage, login)
  assert.equal((await restored.status()).groups.find(g => g.source === source).accounts[1].fixed, true)
  await manage('remove', { uid: one.uid })
  await manage('remove', { uid: two.uid })
  assert.deepEqual(await registry.catalog(), [])
  assert.equal(storage.saved, null)
})

test('account errors use current balances only, respect rotation and retain the actual request status', async () => {
  const storage = vault()
  storage.saved = { rotation: [], records: ['A', 'B'].map(uid => ({
    uid, name: uid, enabled: true, expires: Date.now() + 3600000, config: { id: 'minimax', mode: 'direct', region: 'cn', key: uid }
  })) }
  let amount = 0.3, status = 402
  const request = async (url, { headers }) => {
    if (url.endsWith('/profile')) return Response.json({ user_id: '1' })
    if (url.endsWith('/credit/details')) {
      const remaining = headers.Authorization === 'Bearer A' ? amount : 5
      return Response.json({ details: remaining == null ? [] : [{ remaining_amount: remaining, granted_amount: 1981 }] })
    }
    if (!status) throw Error('private network failure')
    return new Response('sensitive', { status })
  }
  const pool = createAccountPools('', request, storage)
  const model = source + '/MiniMax-M2.7'
  const send = async () => (await pool.resolve(model)).send('messages', {}, AbortSignal.timeout(1000))
  const account = async () => (await pool.status()).groups.find(g => g.source === source).accounts[0]
  await assert.rejects(send(), { status: 402, balanceHint: '计费受限 · 剩余 0.3 积分' })
  assert.equal((await account()).depleted, false)
  amount = 0
  assert.equal((await pool.catalog(true))[0].depleted, true)
  await assert.rejects(send(), { status: 402, balanceHint: '额度已耗尽 · 剩余 0 积分' })
  await pool.manage({ source, action: 'rotate' })
  assert.equal((await pool.catalog())[0].depleted, false)
  await pool.manage({ source, action: 'select', uid: 'A' })
  amount = null
  assert.equal((await pool.catalog(true))[0].depleted, false)
  assert.match((await account()).balanceError, /未提供余额/)
  await assert.rejects(send(), error => error.status === 402 && !error.balanceHint)
  for (const [http, hint] of [[0, /网络/], [403, /访问被拒绝/], [429, /频率/], [401, /重新登录/]]) {
    status = http
    await assert.rejects(send(), { status: http || 502, message: hint })
    const entry = await account()
    assert.equal(entry.needsLogin, http === 401)
    assert.doesNotMatch(entry.lastError, /sensitive|private|积分不足/)
  }
})

test('KroWork authorized client, slow_down and domain validation', async () => {
  let now = Date.now(), polls = 0, host = 'auth.kro.work'
  const provider = deviceLogin(async (url, options) => {
    if (url.endsWith('/auth/device')) return Response.json(code(host))
    if (url.endsWith('/userinfo')) return Response.json({ sub: 'u1', name: 'Test' })
    if (!polls++) return Response.json({ error: 'slow_down' }, { status: 400 })
    return Response.json({ ...token, id_token: 'id-test' })
  }, { PRIVATESERVE_KROWORK_GLOBAL_CLIENT_ID: 'registered' }, () => now)
  await assert.rejects(provider.begin('krowork', 'cn'), { status: 400 })
  const flow = await provider.begin('krowork', 'global')
  now += 3000
  assert.equal((await provider.poll(flow)).interval, 8000)
  now += 8000
  const { grant } = await provider.poll(flow)
  assert.equal(grant.config.userId, 'u1')
  assert.equal(grant.config.key, 'id-test')
  host = 'auth.kro.work.example.org'
  await assert.rejects(provider.begin('krowork', 'global'), { status: 502 })
  now += 700000
  await assert.rejects(provider.poll(flow), { status: 410 })
})

test('IAM requires an explicit delegation before requesting a temporary CodeArts grant', async () => {
  let now = Date.now(), chosen = false
  const provider = deviceLogin(async (url, opts) => {
    const target = new URL(url)
    if (target.pathname.endsWith('/clients')) return Response.json({ client_id: 'app', client_secret: 'app-secret' })
    if (target.pathname.endsWith('/authorize')) return Response.json(code('auth.huaweicloud.com'))
    if (target.pathname.endsWith('/tokens')) return Response.json(token)
    assert.equal(opts.headers['access-token'], token.access_token)
    if (target.pathname.endsWith('/assigned-accounts')) return Response.json({ account_list: [{ account_id: 'abcd', account_name: 'Team' }] })
    if (target.pathname.endsWith('/assigned-agencies')) return Response.json({ agency_list: [{ account_id: 'abcd', agency_name: 'Dev', agency_urn: 'urn:dev' }] })
    assert.equal(target.searchParams.get('agency_urn'), 'urn:dev')
    chosen = true
    return Response.json({ agency_credentials: { access_key_id: 'key', secret_access_key: 'secret', session_token: 'temp', expiration: now + 3600000 } })
  }, {}, () => now)
  await assert.rejects(provider.begin('codearts', 'cn', 'http://localhost'), { status: 400 })
  const flow = await provider.begin('codearts', 'cn', 'https://sso.huaweicloud.com/start')
  now += 3000
  assert.deepEqual(await provider.poll(flow), { choices: ['Team · Dev'] })
  assert.equal(chosen, false)
  const { grant } = await provider.poll(flow, 0)
  assert.equal(grant.config.securityToken, 'temp')
  assert.doesNotMatch(JSON.stringify(grant), /app-secret|access-test|refresh-test/)
})
