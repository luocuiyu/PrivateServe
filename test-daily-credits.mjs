import test from 'node:test'
import assert from 'node:assert/strict'
import { workbuddyDaily, kroDaily, dailyActions } from './platforms/daily-credits.mjs'
import { createAccountPools } from './platforms/account-pool.mjs'

const wb = { region: 'cn', accessToken: 'test-wb', uid: 'user' }
const kro = { mode: 'direct', id: 'krowork', region: 'cn', key: 'test-kro', userId: 'user', deviceId: 'device' }
const eligible = { code: 0, data: { active: true, today_checked_in: false } }

test('WorkBuddy only claims for an explicitly eligible CN account, and never returns raw responses', async () => {
  const paths = []
  const request = async (url, options) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Authorization, 'Bearer test-wb')
    assert.equal(options.headers['X-User-Id'], 'user')
    assert.equal(options.body, '{}')
    paths.push(url)
    return Response.json(paths.length === 1 ? eligible : { code: 0, data: { credit: '100', credit_delayed: true, message: 'test-wb' } })
  }
  await assert.rejects(workbuddyDaily({ ...wb, region: 'global' }, 'test', request), { status: 400 })
  const result = await workbuddyDaily(wb, 'test', request)
  assert.deepEqual(paths, ['https://www.workbuddy.cn/v2/billing/meter/checkin-activity-status',
    'https://www.workbuddy.cn/v2/billing/meter/daily-checkin'])
  assert.equal(result.state, 'done')
  assert.match(result.message, /100.*延迟/)
  assert.doesNotMatch(JSON.stringify(result), /test-wb/)
})

test('WorkBuddy already claimed, inactive, ineligible, missing state and device restrictions never submit', async () => {
  for (const [body, expected, status = 200] of [
    [{ code: 0, data: { today_checked_in: true } }, 'done'],
    [{ code: 0, data: { active: false } }, 'inactive'],
    [{ code: 1002 }, 'inactive', 400], [{ code: 1003 }, 'inactive'],
    [{ code: 0, data: { active: true } }, /未提交/],
    [{ code: 401 }, /官方客户端/], [{ msg: 'sensitive' }, /官方客户端/, 403]
  ]) {
    let calls = 0
    const result = workbuddyDaily(wb, 'test', async () => { calls++; return Response.json(body, { status }) })
    if (expected instanceof RegExp) await assert.rejects(result, expected)
    else assert.equal((await result).state, expected)
    assert.equal(calls, 1)
  }
})

test('WorkBuddy concurrent clicks share one claim and a lost receipt is not retried', async () => {
  const checkin = dailyActions()
  let calls = 0
  const run = () => checkin('first', () => workbuddyDaily(wb, 'test', async () => {
    if (++calls === 1) return Response.json(eligible)
    throw new Error('private network details')
  }))
  const first = run()
  assert.equal(run(), first)
  await assert.rejects(first, /待确认/)
  assert.equal(calls, 2)
  const duplicate = await checkin('first', () => workbuddyDaily(wb, 'test', async url =>
    url.endsWith('daily-checkin') ? Response.json({ code: 1001 }, { status: 400 }) : Response.json(eligible)))
  assert.equal(duplicate.state, 'done')
})

test('KroWork rejects unsupported sources and never claims on inactive or invalid status', async () => {
  await assert.rejects(kroDaily({ ...kro, region: 'global' }), { status: 400 })
  for (const [body, expected] of [
    [{ status: 200, data: { claimedToday: true, canClaim: true } }, 'done'],
    [{ status: 200, data: { canClaim: false } }, 'inactive'],
    [{ status: 200, data: {} }, /未提交/],
    [{ status: 500, data: { canClaim: true } }, /未提交/]
  ]) {
    const result = kroDaily(kro, async (url, options) => {
      assert.equal(options.method, 'GET')
      return Response.json(body)
    })
    if (expected instanceof RegExp) await assert.rejects(result, expected)
    else assert.equal((await result).state, expected)
  }
  const duplicate = await kroDaily(kro, async url => Response.json(url.endsWith('/claim') ? { status: 40901 } :
    { status: 200, data: { canClaim: true } }))
  assert.equal(duplicate.state, 'done')
})

test('An empty claim receipt or ambiguous message cannot confirm a credit award', async () => {
  await assert.rejects(workbuddyDaily(wb, 'test', async url =>
    Response.json(url.endsWith('daily-checkin') ? { code: 0, data: {} } : eligible)), /待确认/)
  await assert.rejects(kroDaily(kro, async url => Response.json(url.endsWith('/claim')
    ? { status: 200, data: {}, message: '未能确定是否已领取' }
    : { status: 200, data: { canClaim: true } })), /待确认/)
})

test('KroWork check-in targets one enabled account and refreshes its balance only', async () => {
  const records = ['one', 'two', 'off'].map(uid => ({ uid, config: { ...kro, key: uid }, expires: Date.now() + 600000,
    name: uid, enabled: uid !== 'off', fixed: uid === 'one' }))
  const calls = []
  const request = async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer two')
    calls.push([options.method, new URL(url).pathname])
    if (url.endsWith('/config/model-map')) return Response.json({ models: { demo: { provider_type: 'openai-chat' } } })
    if (url.endsWith('/credit/balance')) return Response.json({ totalCredits: 288 })
    assert.equal(options.headers['X-User-Timezone'], 'Asia/Shanghai')
    if (url.endsWith('/checkin/status')) return Response.json({ status: 200, data: { canClaim: true } })
    if (url.endsWith('/checkin/claim')) return Response.json({ status: 200, data: { credits: 200 } })
    throw Error('unexpected request')
  }
  const pools = createAccountPools('', request, { load: async () => ({ records, rotation: [] }) })
  const action = { source: 'krowork-cn', action: 'checkin', uid: 'two' }
  await assert.rejects(pools.manage({ ...action, uid: 'off' }), { status: 409 })
  await assert.rejects(pools.manage({ ...action, uid: undefined }), { status: 400 })
  await assert.rejects(pools.manage({ ...action, source: 'minimax-cn' }), { status: 400 })
  assert.equal(calls.length, 0)
  const [a, b] = await Promise.all([pools.manage(action), pools.manage(action)])
  assert.deepEqual(a, b)
  assert.equal(a.uid, 'two')
  assert.match(a.message, /200/)
  assert.deepEqual(calls, [['GET', '/krow/commerce/checkin/status'], ['POST', '/krow/commerce/checkin/claim'],
    ['GET', '/config/model-map'], ['GET', '/krow/commerce/credit/balance']])
  const group = (await pools.status()).groups.find(g => g.source === action.source)
  assert.equal(group.accounts[1].balance.remaining, 288)
  assert.equal(group.accounts[0].balance, undefined)
  assert.equal(group.accounts[0].fixed, true)
})
