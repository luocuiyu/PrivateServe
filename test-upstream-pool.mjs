import assert from 'node:assert/strict'
import test from 'node:test'
import { freeAmdModel, amdCatalog } from './amd-adapter.mjs'
import { createWorkbuddyCredits, createWorkbuddyPool } from './workbuddy-pool.mjs'

const freeDetail = {
  model: {
    enabled: true, context_length: 1048576,
    display_config: { name: 'Qwen4' }, provider_pricing: [{ vision: true, tools: true }],
    token_factory: {
      section: 'public_free', status: { key: 'free_endpoint' },
      interface: { endpoint: '/chat/completions' },
      access: { kind: 'shared_api', model: { value: 'Qwen4-35B-A3B' } },
    },
  },
}

test('AMD catalog accepts only verified public free cards', async () => {
  const request = async url => ({
    ok: true,
    json: async () => String(url).includes('bootstrap')
      ? { section: { key: 'public_free' }, cards: [
        { id: 'model_gateway:Qwen4', detail_url: '/radeon/api/tokenfactory/model?id=free' },
        { id: 'model_gateway:Paid', detail_url: '/radeon/api/tokenfactory/model?id=paid' },
        { id: 'model_gateway:WrongHost', detail_url: 'https://example.com/radeon/api/tokenfactory/model?id=bad' },
      ] }
      : String(url).includes('id=paid')
        ? { model: { ...freeDetail.model, token_factory: { ...freeDetail.model.token_factory, section: 'dedicated' } } }
        : freeDetail,
  })
  const models = await amdCatalog(request)
  assert.deepEqual(models.map(model => model.id), ['amd/Qwen4-35B-A3B'])
  assert.equal(models[0].max_input, 1048576)
  assert.equal(freeAmdModel({ model: { ...freeDetail.model, enabled: false } }), null)
})

test('WorkBuddy credits belong to the account ID even for identical names in the same region', async () => {
  const a = { id: 'a', region: 'cn', name: '工作', remaining: 0 }
  const b = { ...a, id: 'b', remaining: 125.5 }
  const queried = []
  const credits = createWorkbuddyCredits(account => account.id, async account => {
    queried.push(account.id)
    if (account.failed) throw new Error('unavailable')
    return { remaining: account.remaining }
  })
  const [first, second] = await Promise.all([credits(a), credits(b)])
  assert.equal(first.accountId, 'a')
  assert.equal(first.remaining, 0)
  assert.equal(second.accountId, 'b')
  assert.equal(second.remaining, 125.5)
  assert.equal(await credits({ ...b, name: '新名称' }), second)
  await assert.rejects(credits({ ...a, failed: true }, true), /unavailable/)
  assert.equal(await credits(b), second)
  assert.equal((await credits({ ...a, remaining: 20 })).remaining, 20)
  assert.deepEqual(queried, ['a', 'b', 'a', 'a'])
})

test('WorkBuddy coalesces simultaneous queries and a removed account cannot repopulate the cache', async () => {
  const pending = []
  const credits = createWorkbuddyCredits(a => a.id, () => new Promise(resolve => pending.push(resolve)))
  const account = { id: 'one' }
  const old = credits(account)
  assert.equal(credits(account, true), old)
  credits.invalidate(account.id)
  const current = credits(account)
  pending[1]({ remaining: 90 })
  await current
  pending[0]({ remaining: 120 })
  await old
  assert.equal((await credits(account)).remaining, 90)
})

test('WorkBuddy pool rotates and retries another account on rate limit', async () => {
  const used = []
  const pool = createWorkbuddyPool({
    credentials: (_region, pinnedId) => [{ id: 'first' }, { id: 'second' }].filter(account => !pinnedId || account.id === pinnedId),
    refresh: async account => account,
    send: async account => {
      used.push(account.id)
      return account.id === 'first' ? { statusCode: 429, resume () {} } : { statusCode: 200 }
    },
  })
  assert.equal((await pool('cn', {})).statusCode, 200)
  assert.deepEqual(used, ['first', 'second'])
  assert.equal((await pool('cn', {})).statusCode, 200)
  assert.deepEqual(used, ['first', 'second', 'second'])
  assert.equal(pool.status('cn').failovers, 1)
  assert.equal((await pool('cn', {}, undefined, 'second')).statusCode, 200)
  assert.deepEqual(used, ['first', 'second', 'second', 'second'])
})
