import assert from 'node:assert/strict'
import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { bohrProblem, createBohr } from './platforms/bohrium.mjs'
import { createAccountPools } from './platforms/account-pool.mjs'
import { createPlatforms } from './platforms/index.mjs'

const source = 'bohrium-cn'
const device = { verification_url: 'https://vouch.dp.tech/activate', user_code: 'ABC123', device_code: 'private-device', expires_in: 300 }
async function setup (t, run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bohr-private-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const bohr = createBohr(dir, run)
  const storage = {
    persistent: true,
    async load () { return structuredClone(this.saved) },
    async save (data) { this.saved = structuredClone(data) },
    async clear () { delete this.saved }
  }
  const restore = () => createAccountPools(dir, undefined, storage, undefined, bohr)
  const pool = restore()
  const manage = (action, fields) => pool.manage({ source, action, ...fields })
  async function login () {
    const start = await manage('begin')
    assert.equal(start.code, device.user_code)
    assert.doesNotMatch(JSON.stringify(start), /private-device|profile|resume_command/)
    for (let i = 0; i < 10; i++) {
      const result = await manage('poll', { session: start.session })
      if (!result.pending) return result.groups.find(g => g.source === source).accounts
      await new Promise(resolve => setImmediate(resolve))
    }
    assert.fail('login did not finish')
  }
  return { dir, storage, bohr, restore, pool, manage, login }
}

test('bohr reports explicit errors without leaking CLI details or inferring billing from network failure', async t => {
  for (const [code, http, status, hint] of [
    ['NETWORK_ERROR', 503, 503, /网络/],
    ['UPSTREAM_INVALID_GRANT', 502, 401, /重新登录/],
    ['PERMISSION_DENIED', 403, 403, /权限/],
    ['QUOTA_EXCEEDED', 429, 429, /用量已达上限/],
    ['RATE_LIMITED', 429, 429, /频繁/],
    ['BILLING_INSUFFICIENT', 402, 402, /光子余额不足/],
    ['UPSTREAM_TIMEOUT', 504, 504, /超时/]
  ]) {
    const error = bohrProblem({ code, http, message: 'secret' })
    assert.equal(error.status, status)
    assert.match(error.message, hint)
    assert.doesNotMatch(error.message, /secret/)
  }
  let code = 'UPSTREAM_ERROR'
  const { login, pool } = await setup(t, async (home, args) => {
    if (args.includes('--device')) return device
    if (args.includes('--resume')) return {}
    if (args.includes('whoami')) return { user_id: 42 }
    if (args.includes('status')) return { logged_in: true }
    if (args.includes('models')) return { models: ['deepseek-v4-flash-0731'] }
    if (args[0] === 'billing') return { balance: 0 }
    throw bohrProblem({ code, http: 502 })
  })
  await login()
  const [model] = await pool.catalog()
  assert.equal(model.depleted, true)
  const target = await pool.resolve(model.id)
  const send = () => target.send('chat', { messages: [{ role: 'user', content: 'hi' }] }, AbortSignal.timeout(1000))
  await assert.rejects(send(), { status: 502, balanceHint: '额度已耗尽 · 剩余 0 光子' })
  code = 'NETWORK_ERROR'
  await assert.rejects(send(), error => error.kind === 'network' && !error.balanceHint)
})

test('bohr login, account separation, model catalog, photon balance, chat and cleanup', async t => {
  let user = 1, invoked = 0, file, fail = false
  const profiles = new Map()
  const { pool, dir, storage, restore, login, manage } = await setup(t, async (home, args) => {
    if (args.includes('--device')) { profiles.set(home, user); return device }
    if (args.includes('--resume')) return {}
    if (args.includes('whoami')) return { user_id: profiles.get(home), name: '工作账号' }
    if (args.includes('status')) return { logged_in: true }
    if (args.includes('models')) return { models: [
      { id: 'x/y', protocols: ['chat'] }, { id: 'video' }, { id: 'abc', protocols: ['responses'] }, { id: '--bad flag' }
    ] }
    if (args[0] === 'billing' && args[1] === 'photon') return { balance: profiles.get(home) - 1 }
    invoked++
    assert.deepEqual(args.slice(0, 4), ['api', 'POST', '/openapi/v4/chat/complete', '--data-file'])
    file = args[4]
    assert.equal(path.dirname(file), home)
    assert.equal(args[args.indexOf('--payment-source') + 1], 'photon')
    assert.doesNotMatch(args.join(' '), /secret-prompt/)
    const payload = JSON.parse(await fs.readFile(file))
    assert.equal(payload.model, 'x/y')
    assert.deepEqual(payload.messages, [{ role: 'user', content: 'secret-prompt' }])
    assert.equal(payload.stream, false)
    if (fail) throw Object.assign(new Error('不可用'), { status: 503 })
    return { choices: [{ message: { content: 'answer-' + profiles.get(home) } }], usage: { completion_tokens: 2 } }
  })
  const [first] = await login()
  assert.equal(first.balance.remaining, 0)
  assert.equal(first.balance.unit, '光子')
  assert.equal(first.models, 1)
  assert.doesNotMatch(JSON.stringify(await pool.status()), /private-device|profile|secret-prompt/)
  const oldProfile = [...profiles.keys()][0]
  await manage('rename', { uid: first.uid, name: '主账号' })
  assert.equal((await login())[0].name, '主账号')
  await assert.rejects(fs.access(oldProfile))
  user = 2
  const [, second] = await login()
  assert.notEqual(first.uid, second.uid)
  assert.equal(second.balance.remaining, 1)
  assert.equal(storage.saved.records.length, 2)
  assert.doesNotMatch(JSON.stringify(storage.saved), /private-device|ABC123/)
  await manage('select', { uid: second.uid })
  const restored = restore()
  const registry = createPlatforms(dir, undefined, { load: async () => null }, restored)
  const [row] = await registry.catalog()
  assert.equal(row.id, 'bohrium-cn/x/y')
  assert.deepEqual(row.protocols, ['chat', 'messages'])
  assert.equal(registry.supports(row.id, 'responses'), false)
  const used = []
  const target = await registry.resolve(row.id, uid => used.push(uid))
  const send = extra => target.send('chat', { messages: [{ role: 'user', content: [{ type: 'text', text: 'secret-prompt' }] }], ...extra }, AbortSignal.timeout(5000))
  const response = await (await send()).json()
  assert.equal(response.choices[0].message.content, 'answer-2')
  assert.deepEqual(used, [second.uid])
  await assert.rejects(fs.access(file))
  const stream = await send({ stream: true, stream_options: { include_usage: true } })
  assert.match(stream.headers.get('content-type'), /event-stream/)
  assert.match(await stream.text(), /answer-2.*completion_tokens.*\[DONE\]/s)
  await assert.rejects(send({ tools: [{ type: 'function' }] }), { status: 400 })
  assert.equal(invoked, 2)
  fail = true
  await assert.rejects(send(), { status: 503 })
  await assert.rejects(fs.access(file))
  for (const uid of [first.uid, second.uid]) await manage('remove', { uid })
  assert.deepEqual(await fs.readdir(path.join(dir, 'bohr-profiles')), [])
})

test('bohr rejects untrusted login URLs, isolates cancellation and validates profile paths', async t => {
  let rejectUrl = true, aborted = false
  const { dir, bohr, manage } = await setup(t, async (home, args, opts) => {
    if (args.includes('--device')) return rejectUrl ? { ...device, verification_url: 'https://vouch.dp.tech.example.org' } : device
    return new Promise((resolve, reject) => opts.signal.addEventListener('abort', () => { aborted = true; reject(Error('cancelled')) }))
  })
  await assert.rejects(manage('begin'), { status: 502 })
  rejectUrl = false
  const { session } = await manage('begin')
  assert.equal((await manage('poll', { session })).pending, true)
  await manage('cancel', { session })
  assert.equal(aborted, true)
  await assert.rejects(manage('poll', { session }), { status: 410 })
  await assert.rejects(bohr.remove({ id: 'bohrium', region: 'cn', mode: 'cli', profile: '..' }))
  assert.deepEqual(await fs.readdir(path.join(dir, 'bohr-profiles')), [])
})

test('bundled bohr dry-run accepts the fixed chat operation and photon payment', {
  skip: process.platform !== 'win32' || process.arch !== 'x64'
}, async t => {
  const exe = fileURLToPath(new URL('./node_modules/@dptech-corp/bohr-cli-windows-amd64/bin/bohr.exe', import.meta.url))
  const { bohr } = await setup(t, async (home, args) => {
    if (args.includes('--device')) return device
    const { stdout } = await promisify(execFile)(exe, [...args, '--dry-run', '--no-interactive', '-o', 'json'], {
      cwd: home, windowsHide: true, timeout: 10000,
      env: { SystemRoot: process.env.SystemRoot, USERPROFILE: home, HOME: home, APPDATA: home, LOCALAPPDATA: home }
    })
    const { data } = JSON.parse(stdout)
    assert.equal(data.dry_run, true)
    const [op] = data.operations
    assert.equal(op.method, 'POST')
    assert.equal(op.path, '/openapi/v4/chat/complete')
    assert.equal(op.headers['X-Bohrium-Payment-Source'], 'photon')
    assert.deepEqual(op.body, { model: 'gpt-5-nano', messages: [{ role: 'user', content: '你好' }], stream: false })
    return { content: 'dry run' }
  })
  const flow = await bohr.begin()
  const response = await bohr.client(flow.config).forward({ raw_id: 'gpt-5-nano' }, 'chat',
    { messages: [{ role: 'user', content: '你好' }] }, AbortSignal.timeout(10000))
  assert.equal(response.status, 200)
  await flow.cancel()
})
