import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createPlatforms } from './platforms/index.mjs'
import { createAccountPools } from './platforms/account-pool.mjs'
import { deviceLogin } from './platforms/device-login.mjs'
import { kroRegistration } from './platforms/krowork-login.mjs'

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

test('existing KroWork international accounts reappear disabled without network access or legacy key routing', async () => {
  const paused = { id: 'krowork', region: 'global', mode: 'direct', key: 'old', userId: 'user', deviceId: 'device' }
  const source = 'krowork-global'
  const inactive = { uid: 'old', enabled: true, config: paused }
  const active = { uid: 'domestic', enabled: true, config: { ...paused, region: 'cn' } }
  const offline = () => assert.fail('unexpected network request')
  const storage = vault()
  await storage.save({ records: [inactive, active], rotation: [source] })
  const pools = createAccountPools('', offline, storage)
  const status = await pools.status()
  assert.equal(status.locked, false)
  const global = status.groups.find(g => g.source === source)
  assert.equal(global.appLogin, true)
  assert.equal(global.accounts[0].enabled, false)
  assert.equal(global.accounts[0].fixed, false)
  assert.equal(status.groups.some(g => g.source === 'minimax-global'), true)
  assert.equal(status.groups.find(g => g.source === 'krowork-cn').accounts.length, 1)
  await assert.rejects(pools.manage({ source, action: 'begin' }), { status: 400 })
  await pools.manage({ source: 'krowork-cn', uid: 'domestic', action: 'rename', name: '国内账号' })
  assert.equal(storage.saved.records.find(a => a.uid === 'domestic').name, '国内账号')
  await pools.manage({ source: 'krowork-cn', uid: 'domestic', action: 'remove' })
  assert.deepEqual(storage.saved.records, [{ ...inactive, enabled: false, fixed: false, regionalLogin: true }])
  const legacy = vault()
  await legacy.save([paused])
  const registry = createPlatforms('', offline, legacy, pools)
  const legacyStatus = await registry.status()
  assert.equal(legacyStatus.locked, false)
  assert.equal(legacyStatus.platforms.find(p => p.id === 'krowork').configured, false)
  assert.deepEqual(await registry.catalog(true), [])
  await assert.rejects(registry.resolve(source + '/model'), { status: 400 })
  await assert.rejects(registry.manage({ ...paused, action: 'connect' }), { status: 400 })
})

test('KroWork one-click login uses the domestic release client without automatic registration', async () => {
  const offline = () => assert.fail('no registration request expected')
  for (const [env, client] of [[{}, 'release-cn'], [{ PRIVATESERVE_KROWORK_CN_BROWSER_CLIENT_ID: 'override' }, 'override']]) {
    const login = deviceLogin(offline, env, Date.now, { cn: 'release-cn' })
    const pools = createAccountPools('', offline, vault(), login)
    const status = await pools.status()
    assert.doesNotMatch(JSON.stringify(status), /release-cn|override/)
    const source = 'krowork-cn'
    assert.equal(status.groups.find(g => g.source === source).browserReady, true)
    const start = await pools.manage({ source, action: 'begin', method: 'browser' })
    assert.equal(new URL(start.url).searchParams.get('client_id'), client)
    await pools.manage({ source, action: 'cancel', session: start.session })
  }
})

test('KroWork registers once on login, persists only public metadata and fails closed', async () => {
  let store = vault()
  let mode = 'ok', posts = 0, gets = 0
  const request = async (url, options) => {
    const issuer = new URL(url).origin + '/realms/krow'
    const endpoint = issuer + '/clients-registrations/openid-connect'
    assert.equal(options.redirect, 'error')
    if (url.endsWith('/.well-known/openid-configuration')) {
      gets++
      return Response.json({ issuer, registration_endpoint: mode === 'redirect' ? 'https://other.invalid' : endpoint })
    }
    posts++
    assert.equal(url, endpoint)
    assert.equal(options.method, 'POST')
    const body = JSON.parse(options.body)
    assert.equal(issuer, 'https://auth.krowork.com/realms/krow')
    assert.equal(body.client_name, 'PrivateServe')
    assert.equal(body.token_endpoint_auth_method, 'none')
    assert.deepEqual(body.redirect_uris, ['http://127.0.0.1:9821/oauth/krowork/cn/callback'])
    if (mode === 'reject') return new Response('private upstream reason', { status: 403 })
    if (mode === 'wrong') body.redirect_uris = ['https://other.invalid']
    return Response.json({ ...body, client_id: 'local-cn', registration_access_token: 'secret' }, { status: 201 })
  }
  const login = deviceLogin(request, {}, Date.now, {})
  const registrar = () => kroRegistration(request, () => store)
  let register = registrar()
  const start = region => login.begin('krowork', region, '', { register, port: 9821 })
  assert.equal(login.availability('krowork', 'cn').browserReady, false)
  assert.equal(gets, 0)
  const [first, second] = await Promise.all([start('cn'), start('cn')])
  assert.notEqual(first.prompt.url, second.prompt.url)
  assert.equal(new URL(first.prompt.url).searchParams.get('client_id'), 'local-cn')
  assert.doesNotMatch(JSON.stringify([first.prompt, store.saved]), /secret|registration_access_token/)
  register = registrar()
  await start('cn')
  assert.equal(posts, 1)
  store = vault()
  register = registrar()
  mode = 'redirect'
  await assert.rejects(start('cn'), { status: 403 })
  assert.equal(posts, 1)
  mode = 'reject'
  await assert.rejects(start('cn'), error => error.status === 403 && !error.message.includes('private'))
  mode = 'wrong'
  await assert.rejects(start('cn'), { status: 403 })
  assert.equal(store.saved, undefined)
  mode = 'ok'
  assert.equal(new URL((await start('cn')).prompt.url).searchParams.get('client_id'), 'local-cn')
})

test('KroWork browser login isolates callbacks, verifies identity, routes models and renews with the same client', async () => {
  const source = 'krowork-cn', issuer = 'https://auth.krowork.com/realms/krow'
  const storage = vault()
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
  let params, bad = '', renewals = 0, sends = 0, now = Date.now()
  const request = async (url, { body, headers }) => {
    if (url === issuer + '/protocol/openid-connect/token') {
      assert.equal(body.get('client_id'), 'app-cn')
      if (body.get('grant_type') === 'refresh_token') {
        assert.equal(body.get('refresh_token'), token.refresh_token)
        renewals++
      } else {
        assert.equal(body.get('grant_type'), 'authorization_code')
        assert.equal(body.get('redirect_uri'), params.get('redirect_uri'))
        assert.equal(body.get('code'), 'test-code')
        assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), params.get('code_challenge'))
      }
      const iat = Math.floor(now / 1000)
      const claims = { iss: issuer, sub: 'user', aud: 'app-cn', iat, exp: iat + 3600, nonce: params.get('nonce') }
      if (bad) claims[bad] = 'mismatch'
      const text = encode({ alg: 'RS256', kid: 'one' }) + '.' + encode(claims)
      const signature = sign('sha256', Buffer.from(text), privateKey).toString('base64url')
      return Response.json({ ...token, id_token: text + '.' + (bad === 'signature' ? 'invalid' : signature) })
    }
    if (url.endsWith('/certs')) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'one' }] })
    if (url.endsWith('/userinfo')) return Response.json({ sub: 'user', name: 'Kro Test' })
    if (url.endsWith('/config/model-map')) return Response.json({ models: { chat: { provider_type: 'openai-chat' } } })
    if (url.endsWith('/credit/balance')) return Response.json({ totalCredits: 18 })
    if (url.endsWith('/chat/completions')) {
      assert.equal(headers['x-user-id'], 'user')
      if (!sends++) return new Response('', { status: 401 })
      return Response.json({ ok: true })
    }
    throw Error('unexpected request')
  }
  const login = deviceLogin(request, { PRIVATESERVE_KROWORK_CN_CLIENT_ID: 'device-only' }, () => now, {})
  const pools = createAccountPools('', request, storage, login)
  const manage = (action, extra) => pools.manage({ source, action, ...extra }, 9821)
  const begin = async (clientId = 'app-cn') => {
    const result = await manage('begin', { method: 'browser', clientId })
    const url = new URL(result.url)
    params = url.searchParams
    assert.equal(url.origin + url.pathname, issuer + '/protocol/openid-connect/auth')
    assert.equal(params.get('code_challenge_method'), 'S256')
    assert.equal(params.get('redirect_uri'), 'http://127.0.0.1:9821/oauth/krowork/cn/callback')
    assert.notEqual(params.get('state'), result.session)
    assert.doesNotMatch(JSON.stringify(result), /verifier/)
    return { session: result.session }
  }
  const callback = (extra = {}, region = 'cn') => pools.kroCallback(region,
    new URLSearchParams({ state: params.get('state'), iss: issuer, code: 'test-code', ...extra }))
  await assert.rejects(begin('bad id'), { status: 400 })
  const cancelled = await begin()
  await manage('cancel', cancelled)
  assert.equal(callback(), false)
  const session = await begin()
  assert.equal(callback({ state: 'wrong' }), false)
  assert.equal(callback({ iss: 'https://other.invalid' }), false)
  assert.equal(callback({}, 'global'), false)
  assert.equal((await manage('poll', session)).pending, true)
  assert.equal(callback(), true)
  assert.equal(callback(), false)
  const status = await manage('poll', session)
  const group = status.groups.find(g => g.source === source)
  assert.equal(group.browserReady && group.device, true)
  assert.equal(group.accounts[0].balance.remaining, 18)
  assert.doesNotMatch(JSON.stringify(status), /refresh-test|access-test|app-cn|test-code/)
  assert.equal((await pools.catalog())[0].id, source + '/chat')
  const target = await pools.resolve(source + '/chat')
  assert.equal((await target.send('chat', {}, AbortSignal.timeout(5000))).ok, true)
  assert.equal(renewals, 1)
  const before = structuredClone(storage.saved)
  for (bad of ['nonce', 'aud', 'sub', 'iss', 'signature', 'exp']) {
    const retry = await begin('')
    assert.equal(params.get('client_id'), 'app-cn')
    assert.equal(callback(), true)
    await assert.rejects(manage('poll', retry), { status: bad === 'sub' ? 502 : 401 })
    assert.deepEqual(storage.saved, before)
  }
  const expired = await begin()
  now += 301000
  assert.equal(callback(), false)
  await assert.rejects(manage('poll', expired), { status: 410 })
})

test('KroWork authorized client, slow_down and domain validation', async () => {
  let now = Date.now(), polls = 0, host = 'auth.krowork.com'
  const provider = deviceLogin(async (url, options) => {
    if (url.endsWith('/auth/device')) return Response.json(code(host))
    if (url.endsWith('/userinfo')) return Response.json({ sub: 'u1', name: 'Test' })
    if (!polls++) return Response.json({ error: 'slow_down' }, { status: 400 })
    return Response.json({ ...token, id_token: 'id-test' })
  }, { PRIVATESERVE_KROWORK_CN_CLIENT_ID: 'registered' }, () => now)
  await assert.rejects(provider.begin('krowork', 'global'), { status: 400 })
  const flow = await provider.begin('krowork', 'cn')
  now += 3000
  assert.equal((await provider.poll(flow)).interval, 8000)
  now += 8000
  const { grant } = await provider.poll(flow)
  assert.equal(grant.config.userId, 'u1')
  assert.equal(grant.config.key, 'id-test')
  host = 'auth.krowork.com.example.org'
  await assert.rejects(provider.begin('krowork', 'cn'), { status: 502 })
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
