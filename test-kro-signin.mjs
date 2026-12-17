import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { createKroPlugin } from './platforms/kro-plugin.mjs'
import { createAccountPools } from './platforms/account-pool.mjs'
import { deviceLogin } from './platforms/device-login.mjs'

test('KroWork desktop only: SMS, email, renewal and safe account updates', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const issuer = 'https://auth.krowork.com/realms/krow'
  let subject = 'test-user', now = Date.now(), stops = 0
  const encoded = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const actions = []
  function spawn () {
    return {
      async stop () { stops++ },
      async run (data) {
        actions.push(data.action)
        if (data.action === 'sms') return { sent: true }
        if (data.action === 'refresh') assert.equal(data.refresh, 'test-refresh')
        const iat = Math.floor(now / 1000)
        const text = encoded({ alg: 'RS256', kid: 'test' }) + '.' +
          encoded({ iss: issuer, aud: 'krow-website', sub: subject, name: 'User', iat, exp: iat + 1800 })
        return { access: text + '.' + sign('sha256', Buffer.from(text), privateKey).toString('base64url'), refresh: 'test-refresh' }
      }
    }
  }
  const request = async url => {
    if (url.endsWith('/config/model-map')) return Response.json({ models: { demo: { provider_type: 'openai-chat' } } })
    if (url.endsWith('/credit/balance')) return Response.json({ totalCredits: 88 })
    throw Error('unexpected request')
  }
  const plugin = createKroPlugin({ issuer, base: issuer + '/protocol/openid-connect/' }, async url => {
    assert.equal(url, issuer + '/protocol/openid-connect/certs')
    return { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] }
  }, () => now, spawn)
  let saved
  const vault = { load: async () => saved, save: async state => { saved = structuredClone(state) } }
  const login = { ...deviceLogin(request, {}), beginDesktop: plugin.begin, renew: plugin.renew }
  const pools = createAccountPools('', request, vault, login)
  const begin = () => pools.desktopLogin({ action: 'begin' })
  const submit = ({ session }, data) => pools.desktopLogin({ action: 'submit', session, data })
  const sms = { action: 'sms', phone: '13800000000' }
  const email = { action: 'email', email: 'user@example.invalid', password: 'test-password' }
  const source = 'krowork-cn'
  const first = await begin()
  await assert.rejects(begin(), { status: 409 })
  await assert.rejects(pools.manage({ action: 'poll', source, ...first }), { status: 410 })
  await assert.rejects(pools.manage({ action: 'submit', source, ...first, data: sms }), { status: 404 })
  assert.deepEqual(actions, [])
  assert.deepEqual(await submit(first, sms), { sent: true })
  const result = await submit(first, { action: 'verify', code: '123456' })
  const account = result.groups.find(g => g.source === source).accounts[0]
  assert.equal(account.balance.remaining, 88)
  assert.equal(account.models, 1)
  assert.doesNotMatch(JSON.stringify(result), /test-refresh|test-user|123456|13800000000/)
  await assert.rejects(submit(first, email), { status: 410 })
  await assert.rejects(submit(await begin(), sms), { status: 429 })
  await pools.manage({ action: 'rename', source, uid: account.uid, name: '工作' })
  await submit(await begin(), email)
  assert.equal(saved.records.length, 1)
  assert.equal(saved.records[0].name, '工作')
  assert.doesNotMatch(JSON.stringify(saved), /test-password|13800000000|example.invalid/)
  const renewed = await plugin.renew(saved.records[0])
  assert.equal(renewed.config.deviceId, saved.records[0].config.deviceId)
  subject = 'another-user'
  await assert.rejects(plugin.renew(saved.records[0]), { status: 401 })
  now += 61000
  const cancel = await begin()
  await submit(cancel, sms)
  await pools.desktopLogin({ action: 'cancel', ...cancel })
  await assert.rejects(submit(cancel, email), { status: 410 })
  assert.deepEqual(actions, ['sms', 'verify', 'email', 'refresh', 'refresh', 'sms'])
  assert.ok(stops >= 5)
})

test('pinned KroWork worker loads and masks upstream errors without a network connection', async t => {
  const entry = new URL('./platforms/kro-plugin-worker.mjs', import.meta.url)
  const source = `
    globalThis.fetch = async () => { throw Error('private network detail') }
    await import(${JSON.stringify(entry.href)})
  `
  const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), { env: {}, execArgv: [] })
  t.after(() => worker.terminate())
  worker.postMessage({ action: 'email', email: 'user@example.invalid', password: 'test-password' })
  assert.deepEqual(await once(worker, 'message'), [{ failed: true, expired: false }])
})
