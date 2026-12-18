import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createAccountPools } from './platforms/account-pool.mjs'
import { createPlatforms } from './platforms/index.mjs'
import { deviceLogin } from './platforms/device-login.mjs'

const redirect = 'http://127.0.0.1:17321/callback'
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url')

test('KroWork native browser flow binds locally, checks PKCE, isolates CN/global refresh and routes', async t => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const regions = { cn: 'krowork.com', global: 'kro.work' }
  const sessions = new Map(), tokens = new Map(), renewed = [], states = new Set(), routes = []
  let now = Date.now(), saved
  const storage = { load: async () => structuredClone(saved), save: async state => { saved = structuredClone(state) } }
  const request = async (url, { headers, body, redirect: policy }) => {
    assert.equal(policy, 'error')
    const { hostname, pathname } = new URL(url)
    const domain = hostname.split('.').slice(1).join('.')
    const params = sessions.get(domain)
    assert.ok(params)
    const issuer = 'https://auth.' + domain + '/realms/krow'
    if (pathname.endsWith('/token')) {
      assert.equal(url, issuer + '/protocol/openid-connect/token')
      assert.equal(body.get('client_id'), 'krow-app')
      assert.equal(body.has('client_secret'), false)
      if (body.get('grant_type') === 'refresh_token') {
        assert.equal(body.get('refresh_token'), 'refresh-' + domain)
        assert.equal(body.get('scope'), 'openid')
        renewed.push(domain)
      } else {
        assert.equal(body.get('code'), 'test-code-' + domain)
        assert.equal(body.get('redirect_uri'), redirect)
        assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), params.get('code_challenge'))
      }
      const iat = Math.floor(now / 1000)
      const claims = { iss: issuer, sub: 'same-subject', aud: 'krow-app', nonce: params.get('nonce'), iat, exp: iat + 3600 }
      const text = encode({ alg: 'RS256', kid: 'local' }) + '.' + encode(claims)
      const id = text + '.' + sign('sha256', Buffer.from(text), privateKey).toString('base64url')
      tokens.set(domain, id)
      return Response.json({ access_token: 'test-access', id_token: id, refresh_token: 'refresh-' + domain,
        token_type: 'Bearer', expires_in: 3600 })
    }
    if (pathname.endsWith('/certs')) {
      assert.equal(url, issuer + '/protocol/openid-connect/certs')
      return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'local' }] })
    }
    assert.equal(headers.Authorization, 'Bearer ' + tokens.get(domain))
    if (url === 'https://llm.' + domain + '/config/model-map') {
      return Response.json({ models: { demo: { provider_type: 'openai-chat' } } })
    }
    if (url === 'https://api.' + domain + '/krow/commerce/credit/balance') {
      return Response.json({ totalCredits: domain === regions.cn ? 123 : 456 })
    }
    if (url === 'https://llm.' + domain + '/openai/v1/chat/completions') {
      routes.push(domain)
      return Response.json({ ok: true })
    }
    throw Error('unexpected network request')
  }
  const makePools = () => createAccountPools('', request, storage, deviceLogin(request, {}, () => now, {}))
  const pool = makePools()
  const begin = async region => {
    const source = 'krowork-' + region
    const result = await pool.manage({ source, action: 'begin', method: 'app' })
    const manage = action => pool.manage({ source, session: result.session, action })
    t.after(() => manage('cancel').catch(() => {}))
    const link = new URL(result.url)
    const params = link.searchParams
    assert.equal(link.origin + link.pathname, 'https://auth.' + regions[region] + '/realms/krow/protocol/openid-connect/auth')
    assert.equal(params.get('redirect_uri'), redirect)
    assert.equal(params.get('scope'), 'openid')
    assert.equal(params.get('client_id'), 'krow-app')
    assert.equal(params.get('code_challenge_method'), 'S256')
    assert.ok(params.get('nonce') && params.get('state') && !states.has(params.get('state')))
    states.add(params.get('state'))
    assert.doesNotMatch(JSON.stringify(result), /verifier|refresh_token|client_secret/)
    sessions.set(regions[region], params)
    const query = new URLSearchParams({ state: params.get('state'), code: 'test-code-' + regions[region], iss: link.origin + '/realms/krow' })
    return { manage, query, callback: redirect + '?' + query }
  }
  const cancelled = await begin('cn')
  await assert.rejects(begin('global'), { status: 409 })
  await cancelled.manage('cancel')
  const denied = await begin('global')
  assert.equal((await fetch(cancelled.callback)).status, 400)
  denied.query.delete('code')
  denied.query.set('error', 'access_denied')
  assert.equal((await fetch(redirect + '?' + denied.query)).status, 200)
  await assert.rejects(denied.manage('poll'), { status: 401 })
  for (const region of ['global', 'cn']) {
    const { callback, query, manage } = await begin(region)
    assert.equal(pool.kroCallback(region, query), false)
    assert.equal((await fetch(callback, { method: 'POST' })).status, 403)
    assert.equal((await fetch(callback + '&state=second')).status, 400)
    const other = new URLSearchParams(query)
    other.set('iss', 'https://wrong.invalid/')
    assert.equal((await fetch(redirect + '?' + other)).status, 400)
    assert.equal((await manage('poll')).pending, true)
    const receipt = await fetch(callback)
    assert.equal(receipt.status, 200)
    assert.equal(receipt.headers.get('cache-control'), 'no-store')
    assert.doesNotMatch(await receipt.text(), /test-code|test-access/)
    const result = await manage('poll')
    const group = result.groups.find(g => g.source === 'krowork-' + region)
    assert.equal(group.accounts.length, 1)
    assert.equal(group.accounts[0].balance.remaining, region === 'cn' ? 123 : 456)
    assert.doesNotMatch(JSON.stringify(result), /test-code|test-access|refresh-kro|code_verifier/)
    await assert.rejects(manage('poll'), { status: 410 })
  }
  assert.equal(saved.records.length, 2)
  assert.notEqual(saved.records[0].uid, saved.records[1].uid)
  now += 3601000
  // The account pool compares persisted expirations with the system clock.
  for (const account of saved.records) account.expires = Date.now() - 1
  const registry = createPlatforms('', request, { load: async () => null }, makePools())
  const models = await registry.catalog()
  assert.deepEqual(models.map(m => m.id).sort(), ['krowork-cn/demo', 'krowork-global/demo'])
  for (const id of ['krowork-cn/demo', 'krowork-global/demo']) {
    const route = await registry.resolve(id)
    assert.ok((await route.send('chat', {}, AbortSignal.timeout(3000))).ok)
  }
  assert.deepEqual(routes, [regions.cn, regions.global])
  assert.deepEqual(renewed.sort(), Object.values(regions).sort())
})
