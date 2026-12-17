import assert from 'node:assert/strict'
import test from 'node:test'
import data from './workspace-data.js'

const now = new Date(2026, 11, 17, 10, 0).getTime()
const hour = 3600000
const calls = [
  { at: now, model: 'global/a', ok: false, status: 429, ms: 100 },
  { at: now - hour, model: 'cn/a', ok: true, firstMs: 0, inputTokens: 5, outputTokens: 100, ms: 2000 },
  { at: now - hour * 24, model: 'quwork/a', ok: true, firstMs: 123, outputTokens: 7, ms: 2000 },
  { at: now - hour * 24 - 1, model: 'cn/a', ok: false }
]

test('trend uses calendar boundaries, preserves zero and ignores unknown metrics', () => {
  const today = data.trend(calls, 1, now)
  assert.equal(today.buckets.length, 24)
  assert.equal(today.buckets[10].count, 1)
  assert.equal(today.success, 0.5)
  assert.equal(today.first, 0)
  assert.equal(today.tokens, 105)
  assert.equal(today.speed, 50)
  assert.equal(today.points, null)
  assert.equal(data.trend(calls, 7, now).count, 4)
  assert.equal(data.trend([], 30, now).buckets.length, 30)
  assert.equal(data.metrics([]).success, null)
})

test('availability is isolated by route and uses 24 trailing hours', () => {
  const stats = data.indexDay(calls, now)
  assert.equal(stats.get('cn/a').count, 1)
  assert.equal(stats.get('cn/a').slots[23].good, 1)
  assert.equal(stats.get('quwork/a').slots[0].count, 1)
  assert.equal(stats.get('global/a').success, 0)
  assert.equal(stats.get('global/a').slots[0].count, 0)
  assert.equal(data.health(calls)[0].failures, 1)
  assert.equal(data.sourceOf('ext/one/model'), 'external')
})

test('market preserves route IDs, filters before grouping, ranks measured routes first', () => {
  const models = ['quwork/a','cn/a','global/a','quwork/a-v2','pool/a'].map(id => ({
    id, region: id.split('/')[0], raw_id: id.split('/')[1], credit_multiplier: id === 'global/a' ? 0 : null
  }))
  const stats = data.indexDay(calls, now)
  const groups = data.market(models, stats, 'all', 'speed')
  assert.equal(groups.length, 3)
  assert.deepEqual(groups[0].map(m => m.id), ['cn/a','quwork/a','global/a'])
  assert.deepEqual(data.market(models, stats, 'free', 'default').flat(), [models[2]])
  assert.deepEqual(data.market(models, stats, 'fast', 'default').flat(), [models[1]])
  assert.equal(data.market(models, stats, 'stable', 'default').flat().length, 2)
})

test('expiry distinguishes today, rolling windows and unknown or expired grants', () => {
  const accounts = [{ id: 'one', expiring: [0,1,16,100,300].map(n => ({ at: now + n * hour, amount: n })) }, { id: 'two' }]
  assert.deepEqual(data.expiring(accounts, 0, now).map(e => e.amount), [1])
  assert.deepEqual(data.expiring(accounts, 3, now).map(e => e.amount), [1,16])
  assert.deepEqual(data.expiring(accounts, 7, now).map(e => e.amount), [1,16,100])
  assert.equal(data.expiring(accounts, 30, now).length, 4)
})
